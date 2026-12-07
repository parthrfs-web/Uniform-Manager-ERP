const model = require('../src/renderer/policies/annualBulkEditorModel');

function assert(condition, message) { if (!condition) throw new Error(message); }

const rows = [
  { key: model.rowKey('Shirt', { id: 41 }), item_name: 'Shirt', policy: { id: 41, allowed_quantity: 2 } },
  { key: model.rowKey('Shirt XL', { id: 42 }), item_name: 'Shirt XL', policy: { id: 42, allowed_quantity: 0 } },
  { key: model.rowKey('Pant', { id: 43 }), item_name: 'Pant', policy: { id: 43, allowed_quantity: 3 } },
];

const shirtMatches = model.filterRows(rows, 'sHiR');
assert(shirtMatches.length === 2, 'Case-insensitive partial search did not return both Shirt items.');
assert(model.itemKey('  Shirt   XL ') === model.itemKey('shirt xl'), 'Harmless case/whitespace differences produced different item keys.');
assert(model.reconcileVisibleSelection(rows, 'shirt', 'policy:41') === 'policy:41', 'Visible selection was not retained by stable policy ID.');
assert(model.reconcileVisibleSelection(rows, 'pant', 'policy:41') === null, 'A selection hidden by search remained active behind unrelated results.');
assert(model.reconcileVisibleSelection(rows, 'shirt', null) === null, 'Search silently selected an item without a user selection.');

const drafts = new Map();
const applied = new Set();
model.stageInputDraft(drafts, applied, rows[0], '1');
model.applyQuantityDraft(drafts, applied, rows[0], '1');
model.stageInputDraft(drafts, applied, rows[2], '0');
model.applyQuantityDraft(drafts, applied, rows[2], '0');
assert(drafts.get('policy:41') === '1' && drafts.get('policy:43') === '0', 'Searching between items lost or reassigned a staged quantity.');
assert(applied.has('policy:41') && applied.has('policy:43'), 'Applied quantities were not tracked per item.');
assert(model.parseQuantity('0', 'Shirt') === 0, 'Zero was rejected as a valid quantity.');
assert(model.parsePrice('12.75', 'Shirt') === 12.75 && model.parsePrice('0', 'Shirt') === 0, 'Valid decimal or zero Actual Price was rejected.');

let enterApplied = 0;
let enterPrevented = false;
let enterStopped = false;
const handledEnter = model.applyOnEnter({
  key: 'Enter', isComposing: false,
  preventDefault() { enterPrevented = true; },
  stopPropagation() { enterStopped = true; },
}, () => { enterApplied += 1; });
assert(handledEnter && enterApplied === 1 && enterPrevented && enterStopped, 'Enter did not apply exactly once while preventing form/batch default behavior.');
assert(!model.applyOnEnter({ key: 'Enter', isComposing: true, preventDefault() {}, stopPropagation() {} }, () => { enterApplied += 1; }), 'Composing Enter unexpectedly applied a quantity.');
assert(!model.applyOnEnter({ key: 'Tab' }, () => { enterApplied += 1; }) && enterApplied === 1, 'A non-Enter key unexpectedly applied a quantity.');

const selectedKeys = new Set(['policy:41']);
const afterSearchingPant = model.setSelected(selectedKeys, 'policy:43', true);
assert(afterSearchingPant.has('policy:41') && afterSearchingPant.has('policy:43'), 'Selection did not persist while adding an item after a search change.');
const matchingOnly = model.selectMatching(new Set(), rows, 'shirt');
assert(matchingOnly.size === 2 && matchingOnly.has('policy:41') && matchingOnly.has('policy:42') && !matchingOnly.has('policy:43'), 'Select All Matching selected rows outside the current search results.');
const sharedDrafts = new Map([['policy:42', '7']]);
const sharedApplied = new Set(['policy:42']);
const allRowMap = new Map(rows.map((row) => [row.key, row]));
const commonApply = model.applyCommonQuantity(sharedDrafts, sharedApplied, afterSearchingPant, allRowMap, '2');
assert(commonApply.count === 2 && commonApply.quantity === 2, 'Common quantity was not applied to every selected item.');
assert(sharedDrafts.get('policy:41') === '2' && sharedDrafts.get('policy:43') === '2', 'Common quantity was assigned to the wrong stable item keys.');
assert(sharedDrafts.get('policy:42') === '7', 'Applying a new batch overwrote an unrelated staged item.');
model.applyCommonQuantity(sharedDrafts, sharedApplied, new Set(['policy:41']), allRowMap, '0');
assert(sharedDrafts.get('policy:41') === '0' && sharedApplied.has('policy:41'), 'A later common quantity did not replace the selected item draft or zero was rejected.');
assert(sharedDrafts.get('policy:43') === '2', 'A later batch changed an item outside the new selection.');
assert(model.setSelected(afterSearchingPant, 'policy:41', false).has('policy:43'), 'Deselecting one item also cleared another selection.');

for (const invalid of ['-1', '1.5', 'not-a-number', '']) {
  let rejected = false;
  try { model.parseQuantity(invalid, 'Shirt'); } catch (_) { rejected = true; }
  assert(rejected, `Invalid quantity ${JSON.stringify(invalid)} was accepted.`);
}
for (const invalid of ['-0.01', 'not-a-price', '']) {
  let rejected = false;
  try { model.parsePrice(invalid, 'Shirt'); } catch (_) { rejected = true; }
  assert(rejected, `Invalid Actual Price ${JSON.stringify(invalid)} was accepted.`);
}

console.log('Annual bulk editor model regression passed: filtered search, cross-search multi-selection, Select All Matching, stable-key common quantity staging, unrelated draft preservation, Enter-only apply behavior, validation, and zero handling.');
