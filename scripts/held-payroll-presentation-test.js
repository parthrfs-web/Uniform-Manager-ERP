const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');

async function main() {
    const nodes = new Map();
    const node = id => {
        if (!nodes.has(id)) nodes.set(id, {
            value: '', innerHTML: '', textContent: '', disabled: false,
            listeners: {}, classList: { add() {}, remove() {} },
            addEventListener(type, fn) { this.listeners[type] = fn; },
            reset() {}
        });
        return nodes.get(id);
    };
    const escapeHtml = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
    const record = { employee_code: 'TEST001', employee_name: 'Test Employee', unit: 'RAYZON', item_name: 'Whistle', distribution_period: 'Apr 2026', issue_year: 2026, issue_month: 4, original_excess_qty: 5, deducted_quantity: 1, waived_quantity: 2, held_quantity: 2, hold_reason: 'Old reason', hold_event_reason: 'Current reason', hold_date: '2026-04-30', review_id: 1, item_id: 2 };
    const other = { ...record, employee_code: 'TEST002', unit: 'L&T', item_name: 'Belt', held_quantity: 1, review_id: 3, item_id: 4 };
    const payroll = ['Deduct', 'Waive', 'Hold'].map(type => ({ record_type: type, employee_code: 'TEST001', employee_name: 'Test Employee', item_name: type + ' item', quantity: 2, rate: 15, amount: type === 'Deduct' ? 30 : 0, remarks: type + ' remarks' }));
    const archive = { id: 1, payroll_month: 'April 2026', total_recovery_amount: 30, created_at: '2026-05-01T09:00:00' };
    let exported, message;
    const handlers = {};
    const ctx = vm.createContext({
        document: { getElementById: node, addEventListener(type, fn) { (handlers[type] ||= []).push(fn); } },
        window: { uniformManager: { getHeldRecords: async () => [record, other], exportExcel: async config => { exported = config; return { canceled: true }; }, getPayrollArchiveData: async () => ({ archive, records: payroll }) } },
        desktopApi: true, monthNames: { 4: 'April' },
        state: { livePayrollRecords: payroll, payrollArchives: [] },
        escapeHtml, text: escapeHtml, formatCompactMoney: value => 'Rs. ' + Number(value || 0).toFixed(2),
        startProgress() {}, stopProgress() {}, toast: value => { message = value; }, showImportError: error => { throw new Error(error); }
    });
    vm.runInContext(read('reviews/heldRecords.js'), ctx);
    vm.runInContext(read('payroll/payroll.js'), ctx);
    const boot = read('boot.js');
    assert.ok(!boot.includes('id="heldSearchUnit"') && !boot.includes('id="heldSearchItem"'));
    const headers = boot.match(/<table class="held-table">\s*<thead><tr>(.*?)<\/tr>/s)[1];
    assert.equal((headers.match(/<th>/g) || []).length, 8);
    assert.match(read('index.html'), /id="archiveLivePayrollBtn"[^>]*disabled/);
    await ctx.window.loadHeldRecordsPage();
    const heldRows = () => node('heldRecordsRows').innerHTML;
    assert.equal(node('heldSummaryRecords').textContent, '2');
    assert.equal(node('heldSummaryQuantity').textContent, '3');
    assert.equal(node('heldSummaryEmployees').textContent, '2');
    assert.equal(node('heldSummaryUnits').textContent, '2');
    assert.equal((heldRows().match(/<td(?: |>)/g) || []).length, 16);
    for (const action of ['view', 'review', 'resolve']) assert.match(heldRows(), new RegExp('data-held-' + action + '="1:2"'));
    assert.match(heldRows(), /Current reason/);
    assert.doesNotMatch(heldRows(), /2026-04-30/);
    node('heldFilterUnit').value = 'RAYZON';
    vm.runInContext('renderHeldRecords()', ctx);
    assert.doesNotMatch(heldRows(), /TEST002/);
    node('heldFilterItem').value = 'Belt';
    vm.runInContext('renderHeldRecords()', ctx);
    assert.match(heldRows(), /colspan="8"/);
    for (const handler of handlers.click) await handler({ target: { closest: selector => selector === '#heldClearFilters' ? node('heldClearFilters') : null } });
    assert.match(heldRows(), /TEST002/);
    assert.ok(handlers.submit.length, 'Dynamic held resolution form must have a delegated submit handler');
    let prevented = false;
    for (const handler of handlers.submit) await handler({ target: { id: 'heldResolveForm' }, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    ctx.window.showHeldRecordDetails(record, {}, { held_quantity: 2 });
    for (const label of ['Original Excess', 'Previously Deducted', 'Previously Waived', 'Hold Date', '2026-04-30', 'Current reason']) assert.ok(node('heldDetailsText').innerHTML.includes(label));
    const render = () => vm.runInContext('renderDeductions()', ctx);
    const live = () => node('livePayrollRegisterContent').innerHTML;
    render();
    assert.match(live(), /Total Salary Deduction/);
    assert.match(live(), /Rs\. 30\.00/);
    assert.match(live(), /Deduct item/);
    assert.doesNotMatch(live(), /Hold Register|Waive Register|Hold item|Waive item|Waive \/ Hold Rows/);
    assert.equal(node('payrollArchiveContent').innerHTML, '');
    assert.match(node('payrollArchiveManager').innerHTML, /Saved Payroll Registers/);
    assert.equal(node('archiveLivePayrollBtn').disabled, false);
    await vm.runInContext("triggerExcelExport('livePayroll')", ctx);
    assert.equal(JSON.stringify(exported.data.map(row => row[0])), JSON.stringify(['Deduct', 'Waive', 'Hold']));
    ctx.state.livePayrollRecords = payroll.slice(1);
    render();
    assert.match(live(), /No live deductions/);
    assert.equal(node('archiveLivePayrollBtn').disabled, false);
    assert.equal(node('exportLivePayrollBtn').disabled, false);
    ctx.state.livePayrollRecords = [];
    render();
    assert.equal(node('archiveLivePayrollBtn').disabled, true);
    assert.equal(node('exportLivePayrollBtn').disabled, true);
    ctx.window.openArchiveRegisterModal();
    assert.equal(message, 'No live payroll records to archive.');
    ctx.state.payrollArchives = [archive];
    await vm.runInContext('openArchive(1)', ctx);
    assert.match(node('payrollArchiveContent').innerHTML, /Archived Hold Register/);
    assert.match(node('payrollArchiveContent').innerHTML, /Archived Waive Register/);
    assert.match(node('payrollArchiveContent').innerHTML, /Hold item/);
    assert.match(node('payrollArchiveContent').innerHTML, /Waive item/);
    await vm.runInContext("triggerExcelExport('archivePayroll')", ctx);
    assert.equal(JSON.stringify(exported.data.map(row => row[0])), JSON.stringify(['Deduct', 'Waive', 'Hold']));
    console.log('PASS: compact held table, filters, actions, retained details, deduction-only live display, mixed and non-deduction registers, archive and Excel preservation.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
