const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');
async function main() {
  const nodes = new Map(), handlers = {};
  const node = id => {
    if (!nodes.has(id)) {
      const classes = new Set();
      nodes.set(id, { id, value: '', innerHTML: '', textContent: '', hidden: false, dataset: {}, attributes: {}, listeners: {},
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        setAttribute(name, value) { this.attributes[name] = value; },
        classList: { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x) },
        focus() { this.focused = true; }, reset() {}, scrollIntoView() {}, insertAdjacentHTML(_, html) { this.innerHTML += html; },
        toggleAttribute() {} });
    }
    return nodes.get(id);
  };
  const names = ['free', 'rates', 'prices'];
  const tabs = names.map(name => { const n = node('tab-' + name); n.dataset.rulesTab = name; return n; });
  const panels = names.map(name => { const n = node('panel-' + name); n.dataset.rulesPanel = name; return n; });
  const state = {
    reviewQueueCalculationMode: 'item_annual', entitlementOptions: { items: ['Belt Black', 'Whistle'], annualFinancialYears: [2026, 2025], units: ['U1', 'U2'] },
    annualPolicies: [
      { id: 1, item_name: 'Belt Black', financial_year: 2026, allowed_quantity: 0, status: 'Unconfigured' },
      { id: 2, item_name: 'Whistle', financial_year: 2026, allowed_quantity: 0, status: 'Active' },
      { id: 3, item_name: 'Whistle', financial_year: 2025, allowed_quantity: 4, status: 'Active' },
    ],
    policies: [{ id: 4, unit: 'U1', item_name: 'Whistle', yearly_entitlement: 0, item_cost: 15 }],
    missingDeductionRates: [], missingPolicySuggestions: [], items: [{ item_name: 'Whistle' }], employees: [{ unit: 'U1' }, { unit: 'U2' }],
  };
  const escapes = v => String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
  let payload, calls = 0;
  const ctx = vm.createContext({
    state, editingPolicyId: null, policySearch: '', selectedPolicyUnit: null, desktopApi: true,
    document: { getElementById: node, querySelectorAll: selector => selector.includes('[data-rules-tab]') ? tabs : selector.includes('[data-rules-panel]') ? panels : [],
      querySelector: () => node('bulk-submit'), addEventListener(type, fn) { (handlers[type] ||= []).push(fn); } },
    window: { uniformManager: { getActualPriceData: async () => ({ items: ['Whistle'], prices: [{ item_name: 'Whistle', actual_price: 0 }] }), bulkUpdatePolicy: async data => {
      calls++; payload = data; return { state, created: 1, updated: 1, skipped: 0, failed: 0, skippedDetails: [], recalculated: true };
    } } },
    AnnualBulkEditorModel: require('../src/renderer/policies/annualBulkEditorModel'), escapeHtml: escapes, text: escapes,
    renderTableRows: (id, rows, row, empty) => { node(id).innerHTML = rows.map(row).join('') || empty; },
    sortByText: (rows, key) => [...rows].sort((a,b) => key(a).localeCompare(key(b))), normalizeSearch: value => value.toLowerCase(),
    formatCompactMoney: v => String(v), toast() {}, startProgress() {}, stopProgress() {}, setView() {}, render() {},
    showImportError: msg => { throw Error(msg); }, confirm: () => true,
  });
  const run = str => vm.runInContext(str, ctx);
  run(read('policies/policies.js'));
  const click = async id => { for (const fn of node(id).listeners.click || []) await fn({ target: node(id), preventDefault() {} }); };
  const fire = async (id, type, event = {}) => { for (const fn of node(id).listeners[type] || []) await fn({ target: node(id), currentTarget: node(id), preventDefault() {}, ...event }); };
  const tab = name => { ctx.selectRulesTab(name); assert.deepEqual(panels.map(p => p.hidden), names.map(n => n !== name)); };
  ctx.renderPolicies();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(node('annualPolicyRows').innerHTML, /Unconfigured/);
  assert.match(node('annualPolicyRows').innerHTML, /Active/);
  assert.doesNotMatch(node('annualPolicyRows').innerHTML, /data-edit-annual-policy="3"/);
  assert.match(node('actualPriceRows').innerHTML, /Configured/);
  assert.equal(node('missingAnnualPanel').hidden, true);
  assert.equal(node('missingRatesPanel').hidden, true);
  assert.match(node('unitAllowanceModeNote').textContent, /not used/);
  node('annualPolicySearch').value = 'whistle';
  await fire('annualPolicySearch','input');
  assert.doesNotMatch(node('annualPolicyRows').innerHTML, /Belt Black/);
  node('annualBulkFinancialYear').value = '2025';
  await fire('annualBulkFinancialYear','change');
  assert.match(node('annualPolicyRows').innerHTML, /data-edit-annual-policy="3"/);
  assert.doesNotMatch(node('annualPolicyRows').innerHTML, /data-edit-annual-policy="2"/);
  tab('prices'); tab('rates'); tab('free');
  await fire('tab-free','keydown',{ key: 'ArrowRight' });
  assert.equal(panels[1].hidden,false);
  assert.equal(tabs[1].attributes['aria-selected'],'true');
  state.missingDeductionRates = [{ unit: 'U2', item_name: 'Whistle', pending_qty: 2 }];
  state.missingPolicySuggestions = [{ item_name:'Belt Black',financial_year:2025,case_count:1,sample_employee_code:'E1',suggestion_fingerprint:'abc' }];
  state.reviewQueueCalculationMode = 'combined';
  ctx.renderPolicies();
  assert.equal(node('missingRatesPanel').hidden,false);
  assert.equal(node('missingAnnualPanel').hidden,false);
  assert.match(node('unitAllowanceModeNote').textContent,/used in the current/);
  assert.match(node('missingDeductionRateRows').innerHTML,/Configure Rate/);
  assert.match(node('missingPolicyRows').innerHTML,/data-suggestion-fingerprint="abc"/);
  ctx.revealAnnualPolicyForm();
  assert.equal(node('annualManualEntry').open,true);
  tab('rates');
  await click('openBulkUpdateBtn');
  assert.equal(node('managementToolsPanel').classList.contains('show'),true);
  node('bulkUpdateItemSelect').value = 'Whistle';
  node('bulkUpdatePrice').value = '20';
  node('bulkUpdateQty').value = '0';
  node('chkUpdatePrice').checked = true;
  node('chkUpdateQty').checked = false;
  node('bulkCreateMissing').checked = true;
  ctx.window.ManagementToolsContext.selectedUnits.add('U1');
  ctx.window.ManagementToolsContext.selectedUnits.add('U2');
  await click('closeBulkUpdateBtn');
  assert.equal(node('managementToolsPanel').classList.contains('show'),false);
  await click('openBulkUpdateBtn');
  assert.equal(node('bulkUpdatePrice').value,'20');
  assert.equal(ctx.window.ManagementToolsContext.selectedUnits.size,2);
  await fire('bulkUpdateForm','submit');
  assert.equal(calls,0);
  assert.equal(node('bulkUpdateConfirmModal').classList.contains('show'),true);
  await click('bulkConfirmCancelBtn');
  assert.equal(calls,0);
  await fire('bulkUpdateForm','submit');
  await click('bulkConfirmUpdateBtn');
  assert.equal(calls,1);
  assert.equal(payload.create_missing,true);
  assert.equal(payload.update_qty,false);
  assert.equal(payload.new_qty,'0');
  assert.deepEqual(Array.from(payload.units),['U1','U2']);
  assert.equal(node('managementToolsPanel').classList.contains('show'),false);
  assert.equal(node('bulkUpdateResultModal').classList.contains('show'),true);
  await click('bulkResultCloseBtn');
  assert.equal(node('bulkUpdateResultModal').classList.contains('show'),false);
  const html = read('index.html');
  assert.match(html,/setView\('policies'\); selectRulesTab\('rates'\)/);
  assert.match(read('shared/navigation-search.js'),/selectRulesTab\("prices"\)/);
  assert.match(html,/id="rulesRatesPanel"[^>]*hidden/);
  assert.match(html,/id="rulesPricesPanel"[^>]*hidden/);
  assert.match(node('policies').innerHTML,/form="bulkUpdateForm"/);
  console.log('Rules & Prices presentation PASS');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
