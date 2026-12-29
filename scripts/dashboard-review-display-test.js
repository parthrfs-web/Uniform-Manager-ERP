const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { importWorkbook } = require('../src/main/import/smart-importer');

function importRows(db, file, rows) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Emp Code', 'Name', 'Father Name', 'Unit', 'Godown', 'Month', 'Shoes 530', 'Mon. Cap', 'Whistle'],
    ...rows,
  ]), 'DISTRIBUTION');
  XLSX.writeFile(wb, file);
  importWorkbook(file, db);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-dashboard-test-'));
  try {
    const db = await createDatabase(dir);
    const initial = db.getState();
    assert.deepEqual(initial.dashboardReviewCaseCounts, { deducted: 0, waived: 0, held: 0 });
    importRows(db, path.join(dir, 'fixture.xlsx'), [
      ['SYN-001', 'Synthetic One', 'Synthetic Parent', 'UNIT-A', 'Store', 'Apr 2026', 2, 3, 1],
      ['SYN-002', 'Synthetic Two', 'Synthetic Parent', 'UNIT-A', 'Store', 'Apr 2026', 1, 1, 2],
      ['SYN-001', 'Synthetic One', 'Synthetic Parent', 'UNIT-B', 'Store', 'Apr 2026', 1, 2, 0],
    ]);
    for (const [unit, rates] of [['UNIT-A', [300, 70, 10]], ['UNIT-B', [350, 80, 10]]]) {
      for (const [i, item] of ['Shoes 530', 'Mon. Cap', 'Whistle'].entries()) {
        db.upsertPolicy({ unit, item_name: item, yearly_entitlement: 0, item_cost: rates[i] });
        db.upsertAnnualPolicy({ item_name: item, financial_year: 2026, allowed_quantity: 0 });
      }
    }
    db.recalculateReviews();
    const before = db.getState();
    assert.deepEqual(before.dashboardCounts, { excessEmployees: 2, units: 2 });
    assert.equal(before.reviewPendingCount, 8);

    // Check the actual simplified dashboard HTML and detect attempts to render removed elements.
    const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
    const dashboardHtml = html.match(/<!-- Dashboard View -->([\s\S]*?)<!-- Import View -->/)[1];
    const removedIds = ['dashTotalEmployees', 'dashDistRows', 'dashExcessEmployees', 'dashTotalReviews', 'dashTodayImports', 'dashMonthImports', 'dashUnits', 'dashInventoryItems', 'dashPolicies', 'dashboardDistributionChart', 'dashboardReviewChart', 'topUnitsExcess', 'topIssuedItems', 'topEmployeesRecovery', 'topCommonExcess'];
    for (const id of removedIds) assert.ok(!dashboardHtml.includes('id="' + id + '"'), id + ' must not appear on Dashboard');
    for (const id of ['dashActiveEmployees', 'dashPendingReviews', 'dashMissingRates', 'dashRecovered', 'dashDeductedCases', 'dashWaivedCases', 'dashHeldCases', 'lastImport']) {
      assert.equal(dashboardHtml.split('id="' + id + '"').length, 2, id);
    }
    for (const label of ['Active Employees', 'Pending Approvals', 'Missing Rates', 'Total Salary Deduction', 'Approval Summary', 'Last Excel Import']) assert.ok(dashboardHtml.includes(label), label);
    assert.doesNotMatch(dashboardHtml, /Operational overview|UNIFORM OPERATIONS|More dashboard statistics|Quick Actions|Distribution Activity/);

    // Exercise the actual renderer and navigation with a lightweight DOM mock.
    const nodes = new Map();
    const node = id => {
      if (!nodes.has(id)) {
        const classes = new Set();
        nodes.set(id, {
          id, textContent: '', innerHTML: '', style: {}, dataset: {},
          addEventListener() {},
          classList: {
            contains: key => classes.has(key),
            add: key => classes.add(key),
            remove: key => classes.delete(key),
            toggle(key, enabled) { if (enabled) classes.add(key); else classes.delete(key); },
          },
        });
      }
      return nodes.get(id);
    };
    const views = ['dashboard', 'review', 'deductions'].map(node);
    let heldListener;
    let nextState;
    const api = {
      getState: async () => nextState ? await nextState : db.getState(),
      getReviewQueueStage1: async () => db.getReviewQueueStage1(),
      getReviewQueueStage2: async code => db.getReviewQueueStage2(code),
      onHeldQuantitiesReopened: listener => { heldListener = listener; },
    };
    const ctx = vm.createContext({
      window: { uniformManager: api, addEventListener() {} },
      document: {
        getElementById: id => removedIds.includes(id) ? null : node(id),
        querySelectorAll: selector => selector === '.view' ? views : [],
        querySelector: selector => selector === '.view.active' ? views.find(el => el.classList.contains('active')) : null,
        addEventListener() {},
      },
      renderHtml: (id, html, empty) => { node(id).innerHTML = html || empty; },
      showImportError: message => { throw new Error(message); },
      toast() {},
    });
    for (const file of ['renderer.js', 'shared/utils.js', 'dashboard/dashboard.js', 'reviews/reviewQueue.js', 'boot.js']) {
      vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8'), ctx);
    }
    const run = source => vm.runInContext(source, ctx);
    const setState = value => { ctx.testState = value; run('state = testState'); };
    const expect = (id, value) => assert.equal(String(node(id).textContent), String(value), id);
    const tick = () => new Promise(resolve => setImmediate(resolve));
    setState(initial);
    run('renderDashboard()');
    expect('dashActiveEmployees', 0);
    expect('dashPendingReviews', 0);
    expect('dashMissingRates', 0);
    expect('dashRecovered', 'Rs. 0.00');
    expect('lastImport', 'No workbook imported yet.');
    assert.equal(node('dashFixRatesBtn').hidden, true);

    setState({ ...before, missingDeductionRates: [{ item_name: 'Shoes 530', unit: 'UNIT-A' }] });
    run('renderDashboard()');
    expect('dashMissingRates', 1);
    assert.equal(node('dashFixRatesBtn').hidden, false);

    setState(before);
    run('setView("dashboard")');
    await tick();
    expect('dashActiveEmployees', 2);
    expect('dashMissingRates', 0);
    assert.equal(node('dashFixRatesBtn').hidden, true);
    assert.match(node('lastImport').innerHTML, /fixture\.xlsx/);
    expect('dashPendingReviews', 8);
    expect('dashDeductedCases', 0);
    const approve = (row, deduct, waive = 0, hold = 0) => db.updateReview({
      id: row.id, status: 'Completed', approved_by: 'Synthetic Test', reason: 'Test fixture',
      quantity_decisions: { deduct, waive, hold },
    });
    const stage2 = code => db.getReviewQueueStage2(code);
    for (const row of stage2('SYN-001').filter(r => r.item_name === 'Shoes 530')) approve(row, row.remaining_qty);
    ctx.emp = db.getReviewQueueStage1().find(r => r.employee_code === 'SYN-001');
    await run('loadReviewStage2(emp)');
    expect('stg2Amount', '₹380.00');
    expect('sumAmtPending', '₹380.00');
    expect('sumAmtCompleted', '₹950.00');
    expect('sumAmtTotal', '₹950.00');
    assert.match(node('reviewStage2Cards').innerHTML, /Approved deduction:.*₹950\.00/);
    assert.match(node('reviewStage2Cards').innerHTML, /<small>Extra<\/small>/);
    assert.equal(node('stg2RateNote').hidden, true);
    assert.doesNotMatch(node('reviewStage2Cards').innerHTML, /Employee:/);
    const summaryHtml = html.match(/<div id="reviewStage2Content">([\s\S]*?)<div class="modal-backdrop" id="manageHoldModal"/)[1];
    assert.match(summaryHtml, /Approval Summary/);
    assert.match(summaryHtml, /Potential Deduction/);
    assert.match(summaryHtml, /Approved Deduction/);
    assert.doesNotMatch(summaryHtml, /Legacy Deducted|Legacy Waived|Legacy Held/);

    // Returning to Dashboard must draw the saved results without Ctrl+R.
    run('setView("deductions")');
    for (const code of ['SYN-001', 'SYN-002']) {
      for (const row of stage2(code).filter(r => r.remaining_qty > 0)) approve(row, row.remaining_qty);
    }
    const after = db.getState();
    setState(after);
    run('setView("dashboard")');
    expect('dashPendingReviews', 0);
    expect('dashDeductedCases', 8);
    expect('dashRecovered', 'Rs. 1720.00');
    await tick();
    expect('dashActiveEmployees', 2);
    assert.deepEqual(after.dashboardCounts, { excessEmployees: 2, units: 2 });
    assert.equal(after.dashboardReviewQuantities.deducted_quantity, 13);

    // Correcting a previously deducted child updates the decision counts.
    const row = stage2('SYN-001').find(r => r.item_name === 'Mon. Cap' && r.unit === 'UNIT-A');
    db.correctDecision({ itemId: row.child_items[0].id + ":Deduct", newDecision: 'Waive', reason: 'Synthetic correction', correctedBy: 'Synthetic Test' });
    const corrected = db.getState();
    assert.deepEqual(corrected.dashboardReviewCaseCounts, { deducted: 7, waived: 1, held: 0 });
    // Cover the scheduled event refresh while the Dashboard is visible.
    heldListener({ reopenedQuantity: 0 });
    await tick();
    expect('dashDeductedCases', 7);
    expect('dashWaivedCases', 1);
    expect('dashRecovered', 'Rs. 1510.00');

    // A late refresh must not overwrite a more recent state.
    let finish;
    nextState = new Promise(resolve => { finish = resolve; });
    const refresh = run('refreshDashboard()');
    setState(corrected);
    finish(before);
    await refresh;
    expect('dashDeductedCases', 7);
    nextState = null;

    // One child with mixed decisions belongs to each relevant case category.
    const mixedDir = path.join(dir, 'mixed');
    fs.mkdirSync(mixedDir);
    const mixed = await createDatabase(mixedDir);
    importRows(mixed, path.join(dir, 'mixed.xlsx'), [
      ['SYN-003', 'Synthetic Three', 'Synthetic Parent', 'UNIT-A', 'Store', 'Apr 2026', 3, 0, 0],
    ]);
    mixed.upsertPolicy({ unit: 'UNIT-A', item_name: 'Shoes 530', yearly_entitlement: 0, item_cost: 300 });
    mixed.upsertAnnualPolicy({ item_name: 'Shoes 530', financial_year: 2026, allowed_quantity: 0 });
    mixed.recalculateReviews();
    const m = mixed.getReviewQueueStage2('SYN-003')[0];
    mixed.updateReview({ id: m.id, status: 'Completed', approved_by: 'Synthetic Test', reason: 'Mixed', quantity_decisions: { deduct: 1, waive: 1, hold: 1 } });
    const mixedState = mixed.getState();
    assert.deepEqual(mixedState.dashboardReviewCaseCounts, { deducted: 1, waived: 1, held: 1 });
    setState(mixedState);
    run('renderDashboard()');
    expect('dashDeductedCases', 1);
    expect('dashWaivedCases', 1);
    expect('dashHeldCases', 1);

    // Counts remain complete even when the displayed matrix is limited.
    const pagedDir = path.join(dir, 'paged');
    fs.mkdirSync(pagedDir);
    const paged = await createDatabase(pagedDir);
    const rows = Array.from({ length: 301 }, (_, index) => [
      'PAGE-' + index, 'Synthetic Employee ' + index, 'Synthetic Parent', 'UNIT-A', 'Store', 'Apr 2026', 1, 0, 0,
    ]);
    rows.push(['PAGE-0', 'Synthetic Employee 0', 'Synthetic Parent', 'UNIT-B', 'Store', 'Mar 2026', 1, 0, 0]);
    importRows(paged, path.join(dir, 'paged.xlsx'), rows);
    const pagedState = paged.getState({ distributionLimit: 300 });
    assert.equal(pagedState.uniformIssueMatrix.rows.length, 300);
    assert.equal(pagedState.uniformIssueMatrix.totalRows, 302);
    assert.deepEqual(pagedState.dashboardCounts, { excessEmployees: 301, units: 2 });
    console.log('PASS: simplified dashboard layout, empty and populated states, missing rate action, last import, navigation refresh, stale response protection, pending amount, mixed allocations, corrections, full dataset totals.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
