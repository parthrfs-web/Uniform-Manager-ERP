(function attachAnnualBulkEditorModel(root, factory) {
  const api = factory();
  root.AnnualBulkEditorModel = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window, function createAnnualBulkEditorModel() {
  function itemKey(itemName) { return String(itemName || '').trim().toLocaleLowerCase().replace(/\s+/g, ' '); }

  function rowKey(itemName, policy) {
    return policy?.id !== null && policy?.id !== undefined
      ? `policy:${policy.id}`
      : `item:${itemKey(itemName)}`;
  }

  function filterRows(rows, query) {
    const normalizedQuery = String(query || '').trim().toLocaleLowerCase();
    return (rows || []).filter((row) => String(row.item_name || '').toLocaleLowerCase().includes(normalizedQuery));
  }

  function reconcileVisibleSelection(rows, query, selectedKey) {
    if (!selectedKey) return null;
    return filterRows(rows, query).some((row) => row.key === selectedKey) ? selectedKey : null;
  }

  function selectMatching(selectedKeys, rows, query) {
    const selected = new Set(selectedKeys || []);
    filterRows(rows, query).forEach((row) => selected.add(row.key));
    return selected;
  }

  function setSelected(selectedKeys, key, checked) {
    const selected = new Set(selectedKeys || []);
    if (checked) selected.add(key);
    else selected.delete(key);
    return selected;
  }

  function parseQuantity(rawValue, itemName) {
    const value = rawValue === '' || rawValue === null || rawValue === undefined ? NaN : Number(rawValue);
    if (!Number.isInteger(value) || value < 0) throw new Error(`${itemName}: enter a non-negative whole number.`);
    return value;
  }

  function parsePrice(rawValue, itemName) {
    const value = rawValue === '' || rawValue === null || rawValue === undefined ? NaN : Number(rawValue);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${itemName}: enter a valid non-negative Actual Price.`);
    return value;
  }

  function stageInputDraft(drafts, appliedKeys, row, rawValue) {
    drafts.set(row.key, String(rawValue));
    appliedKeys.delete(row.key);
  }

  function applyQuantityDraft(drafts, appliedKeys, row, rawValue) {
    const value = parseQuantity(rawValue, row.item_name);
    drafts.set(row.key, String(value));
    appliedKeys.add(row.key);
    return value;
  }

  function applyCommonQuantity(drafts, appliedKeys, selectedKeys, rowsByKey, rawValue) {
    const selected = [...(selectedKeys || [])];
    if (!selected.length) throw new Error('Select one or more items first.');
    const quantity = parseQuantity(rawValue, 'Allowed annual quantity');
    const rows = selected.map((key) => rowsByKey.get(key));
    if (rows.some((row) => !row)) throw new Error('An item is no longer available. Refresh the item list and try again.');
    rows.forEach((row) => {
      drafts.set(row.key, String(quantity));
      appliedKeys.add(row.key);
    });
    return { quantity, count: rows.length };
  }

  function applyOnEnter(event, apply) {
    if (event?.key !== 'Enter' || event.isComposing) return false;
    event.preventDefault();
    event.stopPropagation();
    apply();
    return true;
  }

  return { itemKey, rowKey, filterRows, reconcileVisibleSelection, selectMatching, setSelected, parseQuantity, parsePrice, stageInputDraft, applyQuantityDraft, applyCommonQuantity, applyOnEnter };
});
