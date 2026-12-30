const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');

async function main() {
  const html = read('index.html');
  const page = html.match(/<section class="view" id="reset">([\s\S]*?)<\/section>/)[1];
  const backup = page.slice(0, page.indexOf('data-danger-panel'));
  const danger = page.slice(page.indexOf('data-danger-panel'), page.indexOf('<details'));
  for (const id of ['backupDbBtn', 'restoreDbBtn']) assert.match(backup, new RegExp('id="' + id + '"'));
  for (const id of ['deletePayrollArchiveBtn', 'resetItemsAndPoliciesBtn', 'resetAcknowledge', 'resetDataBtn']) {
    assert.match(danger, new RegExp('id="' + id + '"'));
  }
  for (const id of ['backupDbBtn', 'restoreDbBtn', 'deletePayrollArchiveBtn', 'resetItemsAndPoliciesBtn', 'resetAcknowledge', 'resetDataBtn', 'dbPath']) {
    assert.equal(html.match(new RegExp('id="' + id + '"', 'g')).length, 1);
  }
  assert.match(danger, /annual free quantities\. Actual item prices and operational history are kept/);
  assert.match(danger, /live deductions and waivers/);
  assert.match(danger, /id="resetDataBtn"[^>]*disabled/);
  assert.match(page, /<details class="panel database-location data-management-support">[\s\S]*?id="dbPath"/);

  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) {
      const classes = new Set();
      nodes.set(id, {
        value: '', checked: false, disabled: id === 'resetDataBtn', textContent: '', style: {}, listeners: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
        classList: { add: v => classes.add(v), remove: v => classes.delete(v), contains: v => classes.has(v) },
        focus() {}
      });
    }
    return nodes.get(id);
  }
  const calls = [], state = { payrollArchives: [{ id: 1 }] };
  let allowRestore = false;
  const api = {};
  for (const name of ['backupDatabase', 'restoreDatabase', 'resetOperationalData', 'resetItemsAndPolicies', 'deleteAllPayrollArchives']) {
    api[name] = async () => { calls.push(name); return { canceled: true, state }; };
  }
  const context = vm.createContext({
    document: { getElementById: node }, desktopApi: true, state, window: { uniformManager: api },
    confirm: () => allowRestore, setTimeout: fn => fn(), startProgress() {}, stopProgress() {},
    toast() {}, showImportError: msg => { throw Error(msg); },
    setView() {}, distributionLimit: 100
  });
  vm.runInContext(read('dashboard/dashboard.js'), context);
  context.render = () => {};
  const fire = async (id, event) => node(id).listeners[event]?.({ target: node(id) });
  const click = async id => { if (!node(id).disabled) await fire(id, 'click'); };
  await click('backupDbBtn');
  await click('restoreDbBtn');
  assert.deepEqual(calls, ['backupDatabase']);
  allowRestore = true;
  await click('restoreDbBtn');
  assert.deepEqual(calls, ['backupDatabase', 'restoreDatabase']);
  await click('resetDataBtn');
  assert.equal(calls.length, 2);
  node('resetAcknowledge').checked = true;
  await fire('resetAcknowledge', 'change');
  assert.equal(node('resetDataBtn').disabled, false);
  node('resetAcknowledge').checked = false;
  await fire('resetAcknowledge', 'change');
  assert.equal(node('resetDataBtn').disabled, true);
  node('resetAcknowledge').checked = true;
  await fire('resetAcknowledge', 'change');
  await click('resetDataBtn');
  assert.equal(calls.at(-1), 'resetOperationalData');

  async function checkModal({ open, confirm, input, modal, message, cancel, phrase, apiName, warning }) {
    const before = calls.length;
    await click(open);
    assert.equal(node(modal).classList.contains('show'), true);
    if (warning) assert.match(node(message).textContent, warning);
    await click(confirm);
    if (warning) assert.match(node(message).textContent, warning);
    await click(confirm);
    assert.match(node(message).textContent, new RegExp(phrase));
    assert.equal(node(confirm).disabled, true);
    node(input).value = phrase.slice(0, -1);
    await fire(input, 'input');
    assert.equal(node(confirm).disabled, true);
    await click(confirm);
    assert.equal(calls.length, before);
    await click(cancel);
    assert.equal(node(modal).classList.contains('show'), false);
    assert.equal(calls.length, before);
    await click(open);
    await click(confirm);
    await click(confirm);
    node(input).value = phrase;
    await fire(input, 'input');
    assert.equal(node(confirm).disabled, false);
    await click(confirm);
    assert.equal(calls.length, before + 1);
    assert.equal(calls.at(-1), apiName);
  }
  await checkModal({
    open: 'resetItemsAndPoliciesBtn', confirm: 'confirmItemsAndPoliciesResetBtn',
    input: 'resetItemsAndPoliciesConfirmInput', modal: 'resetItemsAndPoliciesModal',
    message: 'resetItemsAndPoliciesMessage', cancel: 'cancelItemsAndPoliciesResetBtn',
    phrase: 'RESET ITEMS AND POLICIES', apiName: 'resetItemsAndPolicies',
    warning: /(?:delete[^.]*annual free quantity policies|annual free quantity policies will be deleted)/
  });
  await checkModal({
    open: 'deletePayrollArchiveBtn', confirm: 'confirmPayrollArchiveDeleteBtn',
    input: 'deletePayrollArchiveConfirmInput', modal: 'deletePayrollArchiveModal',
    message: 'deletePayrollArchiveMessage', cancel: 'cancelPayrollArchiveDeleteBtn',
    phrase: 'DELETE PAYROLL ARCHIVE', apiName: 'deleteAllPayrollArchives'
  });
  console.log('Data management layout and confirmation flow: PASS');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
