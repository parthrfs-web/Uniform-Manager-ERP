const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const renderer = path.join(__dirname, '../src/renderer');
const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
const sidebar = html.match(/<aside class="sidebar">([\s\S]*?)<\/aside>/)[1];
const expected = {
  'Daily Work': ['dashboard', 'import', 'review', 'held_records', 'deductions'],
  Reports: ['analytics_monthly', 'analytics_payroll_summary', 'analytics_detailed_report'],
  'Manage Records': ['employees', 'employee_identity_reviews', 'issues', 'correction', 'correction_history'],
  Settings: ['policies', 'reset'],
};
assert.doesNotMatch(sidebar, /dbPath|Local database|db-box/);
assert.equal((html.match(/id="dbPath"/g) || []).length, 1);
assert.match(html, /<section class="view" id="reset">[\s\S]*?id="dbPath"/);

// Build a minimal DOM contract from the actual static sidebar markup.
const groups = [];
const buttons = [];
function element(properties = {}) {
  const classes = new Set();
  const attributes = new Map();
  const listeners = new Map();
  return {
    textContent: '', innerHTML: '', value: '', dataset: {},
    classList: {
      toggle(name, state) { state ? classes.add(name) : classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attributes.set(name, value); },
    removeAttribute(name) { attributes.delete(name); },
    getAttribute(name) { return attributes.get(name); },
    addEventListener(name, callback) { listeners.set(name, callback); },
    dispatch(name, event = {}) { listeners.get(name)?.(event); },
    blur() {}, focus() {}, contains() { return false; },
    ...properties,
  };
}
const groupPattern = /<details class="nav-group"( open)?\s*>\s*<summary class="nav-header">([^<]+)<\/summary>([\s\S]*?)<\/details>/g;
for (const [, expanded, title, contents] of sidebar.matchAll(groupPattern)) {
  const group = { open: Boolean(expanded), querySelector: () => ({ textContent: title }) };
  groups.push(group);
  const routes = [];
  for (const [, route, label] of contents.matchAll(/<button[^>]*data-view="([^"]+)"[^>]*>([^<]+)<\/button>/g)) {
    routes.push(route);
    buttons.push(element({ dataset: { view: route }, textContent: label.replace('&amp;', '&'), closest: () => group }));
  }
  assert.deepEqual(routes, expected[title], title);
}
assert.equal(groups.length, 4);
assert.deepEqual(groups.map(group => group.open), [true, false, false, false]);
assert.equal(new Set(buttons.map(button => button.dataset.view)).size, 15);

const nodes = new Map(['globalNavSearchInput', 'globalNavSearch', 'globalNavSearchResults', 'viewTitle', 'viewSubtitle'].map(id => [id, element()]));
const document = {
  getElementById: id => nodes.get(id),
  querySelectorAll(selector) {
    if (selector === '.nav-button' || selector === '.sidebar .nav-button[data-view]') return buttons;
    return [];
  },
  querySelector(selector) {
    const route = selector.match(/data-view="([^"]+)"/)?.[1];
    return buttons.find(button => button.dataset.view === route);
  },
  addEventListener() {},
};
const context = vm.createContext({ document, window: { addEventListener() {} }, CSS: { escape: value => value } });
for (const file of ['boot.js', 'shared/navigation-search.js']) {
  vm.runInContext(fs.readFileSync(path.join(renderer, file), 'utf8'), context);
}
for (const button of buttons) {
  button.click = () => vm.runInContext('setView(' + JSON.stringify(button.dataset.view) + ')', context);
}
const input = nodes.get('globalNavSearchInput');
const results = nodes.get('globalNavSearchResults');
function search(query, expectedRoute, expectedGroup) {
  input.value = query;
  input.dispatch('input');
  assert.match(results.innerHTML, new RegExp('data-route="' + expectedRoute + '"'));
  assert.ok(results.innerHTML.includes('<small>' + expectedGroup + '</small>'));
  input.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  const current = buttons.find(button => button.dataset.view === expectedRoute);
  assert.equal(current.getAttribute('aria-current'), 'page');
  assert.equal(current.classList.contains('active'), true);
  assert.equal(current.closest().open, true);
  assert.equal(buttons.filter(button => button.classList.contains('active')).length, 1);
}
search('Detailed Report', 'analytics_detailed_report', 'Reports');
groups[1].open = false;
search('yearly report', 'analytics_monthly', 'Reports');
search('Make Corrections', 'correction', 'Manage Records');
search('Duplicate Employees', 'employee_identity_reviews', 'Manage Records');
search('Data Management', 'reset', 'Settings');
search('On Hold', 'held_records', 'Daily Work');
assert.equal(nodes.get('viewTitle').textContent, 'On Hold');
console.log('PASS: all 15 destinations, four collapsible groups, support-only database location, active-route expansion, search and uniform report aliases.');
