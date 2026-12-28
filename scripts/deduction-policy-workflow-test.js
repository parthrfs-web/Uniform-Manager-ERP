const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { importWorkbook } = require('../src/main/import/smart-importer');
const { applyBulkPolicyChange } = require('../src/main/services/review-queue-updates');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-policy-workflow-'));
  try {
    let db = await createDatabase(dir);
    const units = ['AMNS-PORT', 'L&T', 'PETRONET', 'RAYZON'];
    const item = 'Belt Black';
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['Emp Code', 'Name', 'Father Name', 'Unit', 'Godown', 'Month', item],
      ...units.map(unit => ['TEST001', 'Synthetic Employee', 'Synthetic Parent', unit, 'Store', 'Apr 2026', 1]),
      ['TEST002', 'Synthetic History', 'Synthetic Parent', 'AMNS-PORT', 'Store', 'Apr 2026', 1],
    ]), 'DISTRIBUTION');
    const fixture = path.join(dir, 'fixture.xlsx');
    XLSX.writeFile(workbook, fixture);
    importWorkbook(fixture, db);
    db.upsertAnnualPolicy({ item_name: item, financial_year: 2026, allowed_quantity: 0 });
    db.setReviewQueueCalculationMode('item_annual');
    assert.equal(db.saveActualItemPrices([{ item_name: item, actual_price: 100 }]).rejected, 0);
    await db.recalculateReviews();
    const update = payload => applyBulkPolicyChange(db, { item_name: item, units, update_price: true, new_price: 70, update_qty: false, ...payload }, null);
    const old = await update({});
    assert.equal(old.updated, 0);
    assert.equal(old.skipped, 4);
    assert.equal(old.recalculated, false);
    const created = await update({ create_missing: true, new_qty: 1 });
    assert.equal(created.created, 4, 'Explicit bulk creation must configure all four missing policies');
    assert.equal(created.recalculated, true);
    assert.equal(created.skipped, 0);
    const reviews = () => db.getReviewQueueStage2('TEST001');
    assert.equal(reviews().length, 4);
    assert.ok(reviews().every(row => Number(row.live_rate) === 70 && Number(row.remaining_qty) === 1));
    assert.equal(db.getState().missingDeductionRates.length, 0);
    const history = db.getReviewQueueStage2('TEST002')[0];
    db.updateReview({ id: history.id, status: 'Completed', approved_by: 'Test', reason: 'Synthetic', quantity_decisions: { deduct: 1, waive: 0, hold: 0 } });
    db.upsertPolicy({ unit: 'L&T', item_name: item, yearly_entitlement: 3, item_cost: 0 });
    db.upsertPolicy({ unit: 'OTHER', item_name: item, yearly_entitlement: 5, item_cost: 90 });
    assert.equal(db.getState().missingDeductionRates.find(row => row.unit === 'L&T').item_name, item);
    const mixed = await update({ units: ['  l&t  ', 'L&T', 'NEW-UNIT', 'PETRONET'], new_price: 80, new_qty: 2, create_missing: true });
    assert.deepEqual([mixed.created, mixed.updated, mixed.unchanged, mixed.skipped, mixed.failed], [1, 2, 0, 0, 0]);
    const policies = () => db.getState().policies.filter(row => row.item_name === item);
    assert.equal(policies().find(row => row.unit === 'L&T').yearly_entitlement, 3);
    assert.equal(policies().find(row => row.unit === 'NEW-UNIT').yearly_entitlement, 2);
    assert.equal(policies().find(row => row.unit === 'OTHER').item_cost, 90);
    const repeated = await update({ units: ['L&T', 'NEW-UNIT', 'PETRONET'], new_price: 80, new_qty: 2, create_missing: true });
    assert.equal(repeated.unchanged, 3);
    assert.equal(repeated.recalculated, false);
    for (const payload of [
      { create_missing: true, new_qty: '' },
      { create_missing: true, new_qty: -1 },
      { create_missing: true, new_qty: 1.5 },
      { create_missing: true, new_qty: 1, new_price: 0 },
      { new_price: '' }, { new_price: -1 }, { new_price: NaN },
    ]) await assert.rejects(() => update(payload));
    assert.equal(db.getState().livePayrollRecords.find(row => row.employee_code === 'TEST002').amount, 70);
    assert.equal(db.getActualPriceData().prices.find(row => row.item_name === item).actual_price, 100);
    assert.equal(db.getState().annualPolicies.find(row => row.item_name === item && row.financial_year === 2026).allowed_quantity, 0);
    for (const row of reviews()) db.updateReview({ id: row.id, status: 'Completed', approved_by: 'Test', reason: 'Synthetic', quantity_decisions: { deduct: 1, waive: 0, hold: 0 } });
    db = await createDatabase(dir);
    assert.equal(db.getState().livePayrollRecords.filter(row => row.employee_code === 'TEST001').reduce((sum, row) => sum + Number(row.amount), 0), 300);
    assert.equal(db.getState().livePayrollRecords.find(row => row.employee_code === 'TEST002').amount, 70);
    console.log('PASS: four-unit bulk creation, existing-only compatibility, missing rates, mixed update, validation, preserved limits and historical recovery, duplicate labels, restart.');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
