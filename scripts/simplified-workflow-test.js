const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { importWorkbook } = require('../src/main/import/smart-importer');
const buildDetailedReportWorksheet = require('../src/renderer/analytics/detailedReportFormat');

async function main() {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const review = fs.readFileSync(path.join(__dirname, '../src/renderer/reviews/reviewQueue.js'), 'utf8');
  for (const id of ['dashMissingRates', 'annualLimitsPanel', 'unitRatesPanel', 'missingRatesPanel', 'actualItemPricesPanel', 'indRevGeneralReason', 'indRevApprovedBy', 'indRevTransactions']) {
    assert.equal(html.split('id="' + id + '"').length, 2, id + ' must exist exactly once');
  }
  assert.ok(html.indexOf('id="indRevApprovedBy"') < html.indexOf('id="indRevTransactions"'), 'approval fields must precede decisions');
  assert.match(review, /No Deduction \(Waive\)/);
  assert.match(review, /Decide Later \(Hold\)/);
  assert.match(review, /Each action saves immediately/);
  assert.match(html, /<dialog id="reviewHistoryDialog"/);
  assert.doesNotMatch(html, /<details id="indRevHistoryDetails"/);
  assert.ok(html.indexOf('id="reviewHistoryDialog"') > html.indexOf('id="indRevSaveBtn"'), 'history belongs outside the approval form');
  assert.match(html, /id="indRevPreviewStrip" hidden/);
  assert.match(html, /for="indRevGeneralReason">Reason \*<\/label>/);
  assert.match(html, /for="indRevApprovedBy">Approved By \*<\/label>/);
  assert.match(html, /onclick="closeIndividualReviewModal\(\)">Close<\/button>/);
  assert.match(html, /id="indRevPreviewTitle">Unsaved decision preview/);
  const css = fs.readFileSync(path.join(__dirname, '../src/renderer/styles/premium-theme.css'), 'utf8');
  assert.match(css, /#individualReviewModal #indRevTransactions \{\s*display: grid;/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-simplified-workflow-'));
  try {
    const db = await createDatabase(dir);
    const fixture = path.join(dir, 'synthetic.xlsx');
    const items = ['Whistle', 'Shoes 530', 'Pant', 'Other Item'];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['Emp Code', 'Name', 'Father Name', 'Unit', 'Godown', 'Month', ...items],
      ['TEST099', 'Synthetic Employee', 'Synthetic Parent', 'TEST-UNIT', 'Store', 'Apr 2026', 1, 2, 1, 1],
    ]), 'DISTRIBUTION');
    XLSX.writeFile(workbook, fixture);
    importWorkbook(fixture, db);
    const rates = [10, 300, 100, 20];
    for (const [i, item] of items.entries()) {
      db.upsertPolicy({ unit: 'TEST-UNIT', item_name: item, yearly_entitlement: 0, item_cost: rates[i] });
      db.upsertAnnualPolicy({ item_name: item, financial_year: 2026, allowed_quantity: 0 });
    }
    db.saveActualItemPrices([{ item_name: 'Shoes 530', actual_price: 530 }]);
    db.recalculateReviews();
    for (const row of db.getReviewQueueStage2('TEST099')) {
      db.updateReview({ id: row.id, status: 'Completed', approved_by: 'Test', reason: 'Fixture', remarks: 'Confirmed extra issue', quantity_decisions: { deduct: Number(row.remaining_qty), waive: 0, hold: 0 } });
    }
    const report = db.getDetailedDeductionReport({ employeeCode: 'TEST099' });
    assert.deepEqual(report.items, ['Pant', 'Shoes 530', 'Whistle', 'Other Item']);
    assert.equal(report.rows.length, 1);
    assert.equal(report.rows[0].total, 730);
    assert.match(report.rows[0].remarks, /Confirmed extra issue/);
    const layout = buildDetailedReportWorksheet(report);
    assert.deepEqual(layout.headers, ['Sr', 'Sr. No. in their Reg.', 'Code', 'Name', 'Father', 'Unit', 'For Month of', 'Deducted in Month of', ...report.items, 'Total', 'REMARK']);
    assert.equal(layout.worksheetRows[2][3], report.reportTitle);
    assert.equal(layout.worksheetRows[2][9], 300);
    assert.equal(layout.worksheetRows[3][9], 530);
    assert.equal(layout.worksheetRows[5][12], 730);
    assert.equal(layout.autoFilter, 'A5:N6');
    assert.deepEqual(layout.merges, [{ startRow: 2, startCol: 3, endRow: 3, endCol: 3 }]);
    assert.deepEqual(layout.freezePane, { xSplit: 8, ySplit: 5 });
    db.upsertPolicy({ unit: 'TEST-UNIT', item_name: 'Shoes 530', yearly_entitlement: 0, item_cost: 350 });
    db.saveActualItemPrices([{ item_name: 'Shoes 530', actual_price: 600 }]);
    db.recalculateReviews();
    const changed = buildDetailedReportWorksheet(db.getDetailedDeductionReport({ employeeCode: 'TEST099' }));
    assert.equal(changed.worksheetRows[2][9], 300, 'approved rate must remain unchanged');
    assert.equal(changed.worksheetRows[3][9], 600, 'current actual price must refresh');
    assert.equal(changed.worksheetRows[5][12], 730, 'approved recovery must remain unchanged');
    console.log('PASS: simplified UI control contract, template item order, report metadata, remarks, approved amounts and historical rate preservation.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
