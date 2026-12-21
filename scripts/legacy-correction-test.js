const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { importWorkbook } = require('../src/main/import/smart-importer');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-legacy-correction-'));
  try {
    let db = await createDatabase(dir);
    const codes = ['SYN-WAIVE', 'SYN-DEDUCT', 'SYN-PENDING', 'SYN-HOLD', 'SYN-RELEASE', 'SYN-MIXED', 'SYN-INACTIVE', 'SYN-UNTOUCHED', 'SYN-MONTHLY', 'SYN-NEW'];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['Emp Code', 'Name', 'Father Name', 'Unit', 'Godown', 'Month', 'Shoes 530'],
      ...codes.map((code, index) => [code, 'Synthetic Employee ' + index, 'Synthetic Parent', 'TEST-UNIT', 'Store', 'Apr 2026', 3]),
    ]), 'DISTRIBUTION');
    const fixture = path.join(dir, 'fixture.xlsx');
    XLSX.writeFile(workbook, fixture);
    importWorkbook(fixture, db);
    const rate = value => db.upsertPolicy({ unit: 'TEST-UNIT', item_name: 'Shoes 530', yearly_entitlement: 0, item_cost: value });
    rate(300);
    db.upsertAnnualPolicy({ item_name: 'Shoes 530', financial_year: 2026, allowed_quantity: 0 });
    db.recalculateReviews();
    const review = code => db.getReviewQueueStage2(code)[0];
    const child = code => review(code).child_items[0];
    const approve = (code, deduct, waive = 0, hold = 0) => db.updateReview({
      id: review(code).id, status: 'Completed', approved_by: 'Synthetic Test', reason: 'Synthetic fixture',
      quantity_decisions: { deduct, waive, hold },
    });
    const correct = (itemId, newDecision) => db.correctDecision({ itemId, newDecision, reason: 'Synthetic correction', correctedBy: 'Synthetic Test' });
    const allocations = code => {
      const row = child(code);
      return [row.deducted_quantity, row.waived_quantity, row.held_quantity, row.remaining_quantity];
    };
    const recovery = code => db.getState().salaryDeductions.find(row => row.employee_code === code);
    const expectReports = expected => {
      const state = db.getState();
      const sum = rows => rows.reduce((total, row) => total + Number(row.amount || 0), 0);
      assert.equal(sum(state.salaryDeductions), expected);
      assert.equal(sum(state.livePayrollRecords.filter(row => row.record_type === 'Deduct')), expected);
      assert.equal(sum(state.correctionCentreRecords.filter(row => row.record_type === 'Deduct')), expected);
      assert.equal(db.getPayrollSummaryAnalytics({ fy: 2026, month: 4 }).rows.reduce((total, row) => total + row.total_amount, 0), expected);
      assert.equal(db.getMonthlyAnalytics({ fy: 2026, month: 4 }).summary.total_recovery_amount, expected);
      assert.equal(db.getDetailedDeductionReport({ financialYear: 2026, distributionMonth: 4 }).totalAmount, expected);
    };
    approve('SYN-WAIVE', 3);
    approve('SYN-DEDUCT', 0, 3);
    approve('SYN-PENDING', 3);
    approve('SYN-HOLD', 3);
    approve('SYN-RELEASE', 0, 0, 3);
    approve('SYN-MIXED', 1, 1, 1);
    approve('SYN-INACTIVE', 3);
    approve('SYN-UNTOUCHED', 3);
    approve('SYN-MONTHLY', 0, 3);
    const unchanged = recovery('SYN-UNTOUCHED');

    // Reject invalid requests without changing persistence or creating audit entries.
    const before = db.getState();
    assert.throws(() => correct(child('SYN-MIXED').id, 'Waive'), /ambiguous/);
    assert.throws(() => correct(child('SYN-NEW').id, 'Deduct'), /ambiguous/);
    assert.throws(() => correct(child('SYN-WAIVE').id, 'Invalid'), /Invalid correction decision/);
    assert.throws(() => correct(child('SYN-WAIVE').id + ':Deduct', ''), /Invalid correction decision/);
    assert.throws(() => correct('invalid', 'Waive'), /Invalid correction item reference/);
    assert.throws(() => correct(child('SYN-WAIVE').id, 'Deduct'), /same as the current decision/);
    assert.throws(() => correct(child('SYN-RELEASE').id, 'Pending'), /Held Records/);
    assert.equal(db.getState().correctionHistory.length, before.correctionHistory.length);

    // Old numeric ID no longer inserts an allocation with zero quantity.
    const waiveId = child('SYN-WAIVE').id;
    correct(waiveId, 'Waive');
    assert.deepEqual(allocations('SYN-WAIVE'), [0, 3, 0, 0]);
    assert.equal(child('SYN-WAIVE').id, waiveId);
    assert.equal(recovery('SYN-WAIVE'), undefined);
    assert.equal(db.getState().waiveRecords.find(row => row.employee_code === 'SYN-WAIVE').quantity, 3);
    assert.throws(() => correct(waiveId, 'Deduct'), /already been corrected/);
    assert.throws(() => correct(waiveId + ':Waive', 'Deduct'), /already been corrected/);

    // Existing approved amounts remain intact when a new deduction rate is missing.
    rate(0);
    assert.throws(() => correct(child('SYN-DEDUCT').id, 'Deduct'), /positive Deduction Rate/);
    assert.deepEqual(allocations('SYN-DEDUCT'), [0, 3, 0, 0]);
    rate(350);
    correct(String(child('SYN-DEDUCT').id), 'Deduct');
    assert.deepEqual(allocations('SYN-DEDUCT'), [3, 0, 0, 0]);
    assert.equal(recovery('SYN-DEDUCT').amount, 1050);
    assert.equal(db.getState().waiveRecords.some(row => row.employee_code === 'SYN-DEDUCT'), false);

    correct(child('SYN-PENDING').id, 'No Action');
    assert.deepEqual(allocations('SYN-PENDING'), [0, 0, 0, 3]);
    assert.equal(review('SYN-PENDING').status, 'Pending');
    assert.equal(recovery('SYN-PENDING'), undefined);

    const inactiveId = child('SYN-INACTIVE').id;
    db.updateReview({ id: review('SYN-INACTIVE').id, status: 'Pending' });
    assert.throws(() => correct(inactiveId, 'Waive'), /not found/);
    assert.deepEqual(allocations('SYN-INACTIVE'), [0, 0, 0, 3]);

    // The shared correction path must also maintain hold history.
    correct(child('SYN-HOLD').id, 'Hold');
    assert.deepEqual(allocations('SYN-HOLD'), [0, 0, 3, 0]);
    assert.equal(child('SYN-HOLD').hold_history.filter(row => row.event_type === 'Held')[0].quantity, 3);
    assert.ok(db.getHeldRecords().some(row => row.employee_code === 'SYN-HOLD' && row.held_quantity === 3));
    db.resolveHeldQuantity({ reviewId: review('SYN-HOLD').id, itemId: child('SYN-HOLD').id, quantity: 3, decision: 'Deduct', reason: 'Synthetic hold resolution', resolvedBy: 'Synthetic Test' });
    assert.deepEqual(allocations('SYN-HOLD'), [3, 0, 0, 0]);
    assert.equal(recovery('SYN-HOLD').amount, 1050);
    assert.throws(() => correct(child('SYN-HOLD').id + ':Deduct', 'Waive'), /already been corrected/);

    correct(child('SYN-RELEASE').id, 'Waive');
    assert.deepEqual(allocations('SYN-RELEASE'), [0, 3, 0, 0]);
    assert.equal(child('SYN-RELEASE').hold_history.filter(row => row.event_type === 'Resolved')[0].quantity, 3);
    assert.ok(!db.getHeldRecords().some(row => row.employee_code === 'SYN-RELEASE'));

    // Mixed allocations remain independently addressable through the current UI.
    correct(child('SYN-MIXED').id + ':Hold', 'Waive');
    assert.deepEqual(allocations('SYN-MIXED'), [1, 2, 0, 0]);
    assert.equal(recovery('SYN-MIXED').amount, 350);

    correct(child('SYN-MONTHLY').id + ':Waive', 'Hold');
    const monthlyLot = child('SYN-MONTHLY').hold_history.find(row => row.event_type === 'Held');
    assert.ok(monthlyLot);
    const dueDate = new Date(monthlyLot.due_year, monthlyLot.due_month - 1, 2, 12).toISOString();
    assert.equal(db.reopenDueHeldReviews(dueDate), 3);
    assert.equal(db.reopenDueHeldReviews(dueDate), 0);
    assert.deepEqual(allocations('SYN-MONTHLY'), [0, 0, 0, 3]);
    assert.equal(recovery('SYN-UNTOUCHED').id, unchanged.id);
    assert.equal(recovery('SYN-UNTOUCHED').amount, 900);
    expectReports(3350);
    assert.deepEqual(db.getState().dashboardReviewCaseCounts, { deducted: 4, waived: 3, held: 0 });
    const history = db.getState().correctionHistory;
    assert.ok(history.some(row => row.employee_code === 'SYN-WAIVE' && row.old_decision === 'Deduct' && row.new_decision === 'Waive' && row.old_quantity === 3 && row.new_quantity === 3));
    // Restart must not be necessary to repair the decision quantities.
    db = await createDatabase(dir);
    expectReports(3350);
    assert.deepEqual(allocations('SYN-WAIVE'), [0, 3, 0, 0]);
    assert.deepEqual(allocations('SYN-MONTHLY'), [0, 0, 0, 3]);
    console.log('PASS: legacy IDs, invalid and ambiguous requests, correction lock, allocation quantities, rollback, hold lifecycle, audit, payroll/report totals, and restart.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
