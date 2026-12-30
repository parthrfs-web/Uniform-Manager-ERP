const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const renderer = path.join(__dirname, '../src/renderer');
const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
const code = fs.readFileSync(path.join(renderer, 'analytics/analytics.js'), 'utf8');
const modes = ['monthly', 'yearly', 'unit', 'item', 'employee'];
for (const mode of [...modes, 'payroll_summary', 'detailed_report']) {
  const form = html.match(new RegExp('<form id="form_analytics_' + mode + '"[^>]*>([\\s\\S]*?)</form>'))[1];
  assert.match(form, /type="submit" class="primary">Generate Report/);
  assert.match(form, new RegExp('id="btn_export_analytics_' + mode + '" type="button"'));
  assert.equal((html.match(new RegExp('id="btn_export_analytics_' + mode + '"', 'g')) || []).length, 1);
  if (modes.includes(mode)) {
    assert.match(form, /<details class="advanced-filters">\s*<summary>More Filters/);
    assert.doesNotMatch(form, /Emp Code \(Optional\)/);
  }
}
assert.match(html, /<label>Distribution Month<select name="distributionMonth"/);
assert.match(html, /<label>Deduction Record Month<select name="deductionMonth"/);
assert.match(html, /<details class="advanced-filters report-information"[^>]*>\s*<summary>Report Information/);
assert.match(html, /<dt>For Month of<\/dt><dd>Uniform distribution month/);
assert.match(html, /<dt>Deducted in Month of<\/dt><dd>Month the deduction was recorded, not the payroll processing month/);
assert.match(html, /<dt>Register Serial<\/dt><dd>Not available in employee records/);
assert.match(html, /id="btn_edit_detailed_report_rates"[^>]*>Edit Rules &amp; Prices/);

const nodes = new Map();
const node = id => {
  if (!nodes.has(id)) nodes.set(id, { innerHTML: '', value: '', disabled: true });
  return nodes.get(id);
};
const handlers = {};
const notifications = [];
const capturedExports = [];
const result = {
  summary: { total_employees: 1, total_units: 2, total_items_issued: 1, total_quantity_issued: 5,
    total_transactions: 2, average_issue_per_employee: 5, pending_qty_count: 1, deduction_count: 1,
    waiver_count: 1, total_distribution_cost: 75, total_recovery_amount: 20, total_waived_amount: 15 },
  table: [{ issued_at: '2026-12-29T12:00:00', financial_year: 2026, issue_month: 4, employee_code: 'T001',
    employee_name: 'Test Employee', unit: 'UNIT', item_name: 'Whistle', quantity: 5, rate: 15, amount: 75,
    deduction_amount: 20, decision_status: 'Deduct', remarks: 'test' }],
  decisionRegister: [{ employee_code: 'T001', employee_name: 'Test Employee', unit: 'UNIT', item_name: 'Whistle',
    issue_month: 4, issue_year: 2026, quantity: 2, decision: 'Deduct', deduction_amount: 20,
    review_date: '2026-12-29', approved_by: 'Test', current_status: 'Completed' }],
  itemWise: [{ label: 'Whistle', value: 5 }], topEmployees: [], unitWise: [],
  monthlyTrend: [{ month_num: 4, total_qty: 5 }]
};
let response = result;
const context = vm.createContext({
  document: { getElementById: node, addEventListener(type, fn) { (handlers[type] ||= []).push(fn); } },
  window: { buildDetailedReportWorksheet: require('../src/renderer/analytics/detailedReportFormat'),
    uniformManager: { getAnalyticsData: async () => response,
      exportAnalyticsExcel: async config => { capturedExports.push(config); return { canceled: true }; },
      exportDecisionRegisterPdf: async config => { capturedExports.push(config); return { canceled: true }; } } },
  FormData: class { constructor(form) { this.form = form; } entries() { return Object.entries(this.form.values || {}); } },
  startProgress() {}, stopProgress() {}, toast: msg => notifications.push(msg),
  showImportError: err => { throw new Error(err); }
});
vm.runInContext(code, context);
async function submit(mode) {
  for (const fn of handlers.submit) await fn({ target: { id: 'form_analytics_' + mode, values: { fy: '2026', month: '4' } }, preventDefault() {} });
}
async function click(id) {
  for (const fn of handlers.click) await fn({ target: { id }, preventDefault() {} });
}
(async () => {
  for (const mode of modes) {
    await submit(mode);
    const markup = node('content_analytics_' + mode).innerHTML;
    const primary = markup.split('<div class="panel flush">')[0];
    assert.equal((primary.match(/<article>/g) || []).length, 6);
    assert.match(primary, /₹75\.00/);
    assert.match(primary, /₹20\.00/);
    for (const title of ['Distribution Breakdown', 'Review Decisions', 'More Statistics']) {
      assert.ok(markup.includes('<details class="panel report-disclosure"><summary>' + title));
    }
    assert.ok(markup.indexOf('Distribution Records') < markup.indexOf('Distribution Breakdown'));
    assert.match(markup, /Record Date/);
    assert.match(markup, /Valuation Rate/);
    assert.match(markup, /otherwise the configured deduction rate or inventory cost/);
    assert.match(node('dr_' + mode + '_table_body').innerHTML, /₹20\.00/);
    assert.equal(node('btn_export_analytics_' + mode).disabled, false);
    await click('btn_export_analytics_' + mode);
    assert.equal(capturedExports.at(-1).headers[8], 'Current Rate'); // existing workbook format
    assert.equal(capturedExports.at(-1).data[0][10], 20);
    await click('btn_export_dr_' + mode + '_excel');
    assert.equal(capturedExports.at(-1).data[0][7], 20);
    await click('btn_export_dr_' + mode + '_pdf');
    assert.ok(capturedExports.at(-1).filename.endsWith('.pdf'));
  }
  for (const mode of ['payroll_summary','detailed_report']) {
    response = { rows: [], items: [] };
    await submit(mode);
    assert.equal(node('btn_export_analytics_' + mode).disabled, true);
    assert.match(notifications.at(-1), /No deductions found/);
    assert.match(node('content_analytics_' + mode).innerHTML, /No finalized deductions/);
  }
  response = { items: ['Whistle'], itemInfo: [{ item: 'Whistle', actual_rate: 15, deduction_rate: 10, max_supplied_pa: 0 }],
    rows: [{ employee_code: 'T001', employee_name: 'Test Employee', unit: 'UNIT', payroll_month: 'Apr 2026',
      items: { Whistle: 2 }, total_amount: 20 }] };
  await submit('payroll_summary');
  assert.equal(node('btn_export_analytics_payroll_summary').disabled, false);
  assert.match(node('content_analytics_payroll_summary').innerHTML, /₹20\.00/);
  await click('btn_export_analytics_payroll_summary');
  assert.equal(capturedExports.at(-1).data[0].at(-1), 20);
  response = { ...response, reportTitle: 'Deductions Apr-26', rows: [{ sr: 1, employee_code: 'T001', employee_name: 'Test Employee',
    unit: 'UNIT', for_month: 'Apr-26', deduction_month_display: 'Dec-26', items: { Whistle: 2 }, total: 20 }] };
  await submit('detailed_report');
  assert.equal(node('btn_export_analytics_detailed_report').disabled, false);
  assert.equal(node('btn_edit_detailed_report_rates').disabled, false);
  assert.match(node('content_analytics_detailed_report').innerHTML, /₹20\.00/);
  await click('btn_export_analytics_detailed_report');
  assert.ok(capturedExports.at(-1).worksheetRows.length > 0);
  console.log('PASS: all seven report forms, six primary metrics, collapsed breakdowns and decisions, correct date/value labels, empty and populated deduction states, existing Excel/PDF exports.');
})().catch(error => { console.error(error); process.exitCode = 1; });
