let actualPriceData = null;
let actualPriceDraftRows = [];
let pendingActualPriceImport = null;
let actualPriceLoadPromise = null;
let actualPricesEditMode = false;
let actualPriceBulkDrafts = new Map();
let actualPriceBulkApplied = new Set();
let actualPriceBulkSelectedKey = null;
let actualPriceBulkSearch = '';
let actualPriceBulkSaving = false;
let selectedAnnualBulkYear = null;
let annualBulkDrafts = new Map();
let annualBulkAppliedDrafts = new Set();
let annualBulkItemRows = new Map();
let annualBulkSelectedKeys = new Set();
let annualBulkSearch = "";
let annualBulkSaving = false;

// Tabs only change presentation; forms and drafts stay mounted.
function selectRulesTab(name) {
  const tabs = [...document.querySelectorAll('#policies [data-rules-tab]')];
  if (!tabs.some(tab => tab.dataset.rulesTab === name)) return;
  tabs.forEach(tab => {
    const active = tab.dataset.rulesTab === name;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('#policies [data-rules-panel]').forEach(panel => {
    panel.hidden = panel.dataset.rulesPanel !== name;
  });
}

document.querySelectorAll('#policies [data-rules-tab]').forEach(tab => {
  tab.addEventListener('click', () => selectRulesTab(tab.dataset.rulesTab));
  tab.addEventListener('keydown', event => {
    const tabs = [...document.querySelectorAll('#policies [data-rules-tab]')];
    const index = tabs.indexOf(tab);
    const next = ({ ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 })[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectRulesTab(tabs[next].dataset.rulesTab);
    tabs[next].focus();
  });
});

function revealAnnualPolicyForm() {
  selectRulesTab('free');
  const details = document.getElementById('annualManualEntry');
  if (details) details.open = true;
}

function renderAnnualPolicyRecords() {
  const search = String(document.getElementById('annualPolicySearch')?.value || '').trim().toLowerCase();
  const rows = (state.annualPolicies || []).filter(row =>
    (selectedAnnualBulkYear === null || Number(row.financial_year) === Number(selectedAnnualBulkYear)) &&
    (!search || String(row.item_name || '').toLowerCase().includes(search)));
  renderTableRows("annualPolicyRows", rows, (row) => `
    <tr><td>${text(row.item_name)}</td><td>FY ${text(row.financial_year)}</td><td>${text(row.allowed_quantity)}</td><td>${text(row.status)}</td>
      <td><div class="row-actions"><button data-edit-annual-policy="${row.id}">Edit</button><button class="danger" data-delete-annual-policy="${row.id}">Delete</button></div></td></tr>
  `, "No annual policy records match this year and search.", 5);
}
document.getElementById('annualPolicySearch')?.addEventListener('input', renderAnnualPolicyRecords);

function setPolicyEditMode(policyId = null) {
  editingPolicyId = policyId ? String(policyId) : null;
  document.getElementById("savePolicyBtn").textContent = editingPolicyId ? "Update Policy" : "Save Policy";
}

async function refreshReviewQueueAfterPolicyChange() {
  if (typeof window.refreshReviewQueue === "function") await window.refreshReviewQueue();
}

function entitlementOptionValues(type) {
  const options = state.entitlementOptions || {};
  if (type === "items") return options.items || [];
  if (type === "units") return options.units || [];
  if (type === "financialYears") return options.annualFinancialYears || [];
  return [];
}

function requireEntitlementOption(input, type, label) {
  const value = String(input?.value || "").trim();
  const options = entitlementOptionValues(type);
  const match = options.find((option) => String(option).trim().toLowerCase() === value.toLowerCase());
  if (!match) throw new Error(options.length
    ? `Select ${label} from the available database options.`
    : `No ${label.toLowerCase()} options are available in the database.`);
  input.value = String(match);
  return input.value;
}

function annualPolicyKey(itemName) { return AnnualBulkEditorModel.itemKey(itemName); }

function annualPolicyDraftKey(itemName, policy) {
  return AnnualBulkEditorModel.rowKey(itemName, policy);
}

function annualPolicyDraftValue(row) {
  return annualBulkDrafts.has(row.key) ? annualBulkDrafts.get(row.key) : String(Number(row.policy?.allowed_quantity || 0));
}

function annualPolicyDraftChanged(row) {
  return annualBulkDrafts.has(row.key)
    && annualBulkDrafts.get(row.key) !== String(Number(row.policy?.allowed_quantity || 0));
}

function annualBulkHasUnsavedChanges() {
  return [...annualBulkItemRows.values()].some(annualPolicyDraftChanged);
}

function renderAnnualBulkItemList() {
  const list = document.getElementById('annualBulkItemList');
  if (!list) return;
  const focusedItemKey = document.activeElement?.dataset?.annualBulkSelect || null;
  const query = annualBulkSearch.trim().toLocaleLowerCase();
  const rows = AnnualBulkEditorModel.filterRows([...annualBulkItemRows.values()], query);
  list.innerHTML = rows.map((row) => {
    const changed = annualPolicyDraftChanged(row);
    const checked = annualBulkSelectedKeys.has(row.key);
    return `<label class="annual-bulk-item-option${checked ? ' selected' : ''}" data-annual-bulk-row="${escapeHtml(row.key)}">
      <input type="checkbox" data-annual-bulk-select="${escapeHtml(row.key)}"${checked ? ' checked' : ''}${annualBulkSaving ? ' disabled' : ''} aria-label="Select ${escapeHtml(row.item_name)}" />
      <span class="annual-bulk-item-name">${escapeHtml(row.item_name)}</span>
      <span class="annual-bulk-item-values"><span>Current: ${Number(row.policy?.allowed_quantity || 0)}</span>${changed ? `<strong>Staged: ${escapeHtml(annualPolicyDraftValue(row))}</strong>` : '<span>Unchanged</span>'}</span>
    </label>`;
  }).join('') || `<div class="annual-bulk-empty">${query ? 'No recognized items match this search.' : 'No recognized items are available for this financial year.'}</div>`;
  if (focusedItemKey) {
    [...list.querySelectorAll('[data-annual-bulk-select]')]
      .find((checkbox) => checkbox.dataset.annualBulkSelect === focusedItemKey)?.focus();
  }
  const matchingSelected = rows.filter((row) => annualBulkSelectedKeys.has(row.key)).length;
  const selectMatching = document.getElementById('annualBulkSelectMatchingBtn');
  if (selectMatching) selectMatching.disabled = annualBulkSaving || rows.length === 0 || matchingSelected === rows.length;
  const selectedCount = document.getElementById('annualBulkSelectedCount');
  if (selectedCount) selectedCount.textContent = `${annualBulkSelectedKeys.size} item${annualBulkSelectedKeys.size === 1 ? '' : 's'} selected`;
}

function updateAnnualBulkDraftSummary() {
  const summary = document.getElementById('annualBulkDraftSummary');
  const save = document.getElementById('annualBulkSaveBtn');
  if (!summary || !save) return;
  const changed = [...annualBulkItemRows.values()].filter(annualPolicyDraftChanged);
  summary.textContent = changed.length
    ? `${changed.length} item change(s) staged for FY ${selectedAnnualBulkYear}.`
    : 'No changes staged.';
  save.disabled = annualBulkSaving || changed.length === 0;
  document.getElementById('annualBulkCancelBtn')?.toggleAttribute('disabled', annualBulkSaving);
  document.getElementById('annualBulkCloseBtn')?.toggleAttribute('disabled', annualBulkSaving);
  document.getElementById('annualBulkSearch')?.toggleAttribute('disabled', annualBulkSaving);
  document.getElementById('annualBulkQuantityInput')?.toggleAttribute('disabled', annualBulkSaving);
  document.getElementById('annualBulkApplySelectedBtn')?.toggleAttribute('disabled', annualBulkSaving || annualBulkSelectedKeys.size === 0);
  document.getElementById('annualBulkClearSelectionBtn')?.toggleAttribute('disabled', annualBulkSaving || annualBulkSelectedKeys.size === 0);
}

function renderAnnualBulkSelection() {
  renderAnnualBulkItemList();
  const selected = [...annualBulkSelectedKeys].map((key) => annualBulkItemRows.get(key)).filter(Boolean);
  const selectedSummary = document.getElementById('annualBulkSelectedSummary');
  if (selectedSummary) selectedSummary.textContent = selected.length
    ? `${selected.length} selected. Applying the common quantity will stage it for every selected item.`
    : 'Select one or more items, then apply one common quantity to the selection.';
  updateAnnualBulkDraftSummary();
}

function renderAnnualBulkEditor() {
  const select = document.getElementById('annualBulkFinancialYear');
  if (!select) return;
  const years = entitlementOptionValues('financialYears').map(Number).filter((year) => Number.isInteger(year));
  if (selectedAnnualBulkYear === null || !years.includes(Number(selectedAnnualBulkYear))) selectedAnnualBulkYear = years[0] ?? null;
  select.innerHTML = years.map((year) => `<option value="${year}">FY ${year}-${String((year + 1) % 100).padStart(2, '0')}</option>`).join('');
  select.value = selectedAnnualBulkYear === null ? '' : String(selectedAnnualBulkYear);

  const knownItems = [...new Map(entitlementOptionValues('items')
    .map((name) => [annualPolicyKey(name), String(name || '').trim()])
    .filter(([key, name]) => key && name)).values()];
  const existing = new Map((state.annualPolicies || [])
    .filter((row) => Number(row.financial_year) === Number(selectedAnnualBulkYear))
    .map((row) => [annualPolicyKey(row.item_name), row]));
  annualBulkItemRows = new Map(knownItems.map((itemName) => {
    const policy = existing.get(annualPolicyKey(itemName));
    const key = annualPolicyDraftKey(itemName, policy);
    return [key, { key, item_name: itemName, policy }];
  }));
  const availableKeys = new Set(annualBulkItemRows.keys());
  annualBulkSelectedKeys = new Set([...annualBulkSelectedKeys].filter((key) => availableKeys.has(key)));
  document.getElementById('annualBulkDownloadBtn').disabled = years.length === 0 || knownItems.length === 0;
  document.getElementById('annualBulkUploadBtn').disabled = years.length === 0 || knownItems.length === 0;
  const status = document.getElementById('annualBulkStatus');
  if (status) status.textContent = selectedAnnualBulkYear === null
    ? 'No financial year is available.'
    : `${knownItems.length} recognized items · FY ${selectedAnnualBulkYear}-${String((selectedAnnualBulkYear + 1) % 100).padStart(2, "0")}`;
  renderAnnualPolicyRecords();
  if (document.getElementById('annualBulkModal')?.classList.contains('show')) renderAnnualBulkSelection();
}

function openAnnualBulkModal({ keepDrafts = false } = {}) {
  if (!keepDrafts) {
    annualBulkDrafts.clear();
    annualBulkAppliedDrafts.clear();
    annualBulkSelectedKeys.clear();
    annualBulkSearch = '';
  }
  renderAnnualBulkEditor();
  const modal = document.getElementById('annualBulkModal');
  if (!modal) return;
  modal.classList.add('show');
  modal.setAttribute('aria-hidden', 'false');
  document.getElementById('annualBulkFinancialYear').disabled = true;
  document.getElementById('annualBulkErrors').hidden = true;
  renderAnnualBulkSelection();
  document.getElementById('annualBulkSearch')?.focus();
}

function closeAnnualBulkModal({ force = false } = {}) {
  if (!force && annualBulkHasUnsavedChanges() && !confirm('Discard all unsaved annual quantity edits?')) return false;
  annualBulkDrafts.clear();
  annualBulkAppliedDrafts.clear();
  annualBulkSelectedKeys.clear();
  annualBulkSearch = '';
  const modal = document.getElementById('annualBulkModal');
  modal?.classList.remove('show');
  modal?.setAttribute('aria-hidden', 'true');
  document.getElementById('annualBulkFinancialYear').disabled = false;
  const search = document.getElementById('annualBulkSearch');
  if (search) search.value = '';
  document.getElementById('annualBulkErrors').hidden = true;
  updateAnnualBulkDraftSummary();
  return true;
}

function validateAnnualBulkQuantity(rawValue, itemName) {
  return AnnualBulkEditorModel.parseQuantity(rawValue, itemName);
}

async function loadActualPriceData(force = false) {
  if (actualPriceData && !force) return actualPriceData;
  if (!window.uniformManager?.getActualPriceData) return null;
  if (actualPriceLoadPromise && !force) return actualPriceLoadPromise;
  actualPriceLoadPromise = (async () => {
    actualPriceData = await window.uniformManager.getActualPriceData();
    actualPriceDraftRows = (actualPriceData.prices || []).map((row) => ({ item_name: row.item_name, actual_price: String(row.actual_price), existing: true }));
    renderActualPriceTable();
    return actualPriceData;
  })();
  try { return await actualPriceLoadPromise; }
  finally { actualPriceLoadPromise = null; }
}
window.refreshActualPriceData = async function () {
  actualPriceData = null;
  return loadActualPriceData(true);
};

function renderActualPriceTable() {
  const body = document.getElementById('actualPriceRows');
  if (!body) return;
  const search = String(document.getElementById('actualPriceSearch')?.value || '').trim().toLowerCase();
  const catalog = actualPriceData?.items || [];
  body.innerHTML = actualPriceDraftRows.map((row, index) => {
    const matches = !search || !row.item_name || row.item_name.toLowerCase().includes(search);
    const itemCell = row.existing
      ? `<td><span>${escapeHtml(row.item_name)}</span></td>`
      : `<td><select class="actual-price-item" aria-label="Select item"><option value="">Select item…</option>${catalog.map((item) => `<option value="${escapeHtml(item)}" ${item.toLowerCase() === row.item_name.toLowerCase() ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select></td>`;
    const disabled = actualPricesEditMode ? '' : 'disabled';
    return `<tr data-actual-price-index="${index}" style="${matches ? '' : 'display:none;'}">${itemCell.replace('<select ', `<select ${disabled} `)}<td><input class="actual-price-value" type="number" min="0" step="0.01" required ${disabled} value="${escapeHtml(row.actual_price)}" aria-label="Actual Price for ${escapeHtml(row.item_name || 'new item')}"></td><td>${row.existing ? 'Configured' : 'New'}</td><td>${row.existing ? `<button type="button" class="danger" data-delete-actual-price="${escapeHtml(row.item_name)}">Delete</button>` : `<button type="button" class="secondary" data-remove-actual-price-row ${actualPricesEditMode ? '' : 'disabled'}>Remove</button>`}</td></tr>`;
  }).join('') || `<tr><td colspan="4" class="muted">No Actual Prices configured yet. Use Add Item Price or Bulk Import Actual Prices.</td></tr>`;
}

function actualPriceBulkRows() {
  const prices = new Map((actualPriceData?.prices || []).map((row) => [AnnualBulkEditorModel.itemKey(row.item_name), Number(row.actual_price)]));
  return (actualPriceData?.items || []).map((itemName) => ({
    key: AnnualBulkEditorModel.itemKey(itemName),
    item_name: itemName,
    current: prices.has(AnnualBulkEditorModel.itemKey(itemName)) ? prices.get(AnnualBulkEditorModel.itemKey(itemName)) : null,
  }));
}

function actualPriceBulkChanged(row) {
  if (!actualPriceBulkDrafts.has(row.key)) return false;
  const draft = actualPriceBulkDrafts.get(row.key);
  return row.current === null || Number(draft) !== row.current;
}

function renderActualPriceBulkList(rows) {
  const list = document.getElementById('actualPriceBulkList');
  if (!list) return;
  const filtered = AnnualBulkEditorModel.filterRows(rows, actualPriceBulkSearch);
  if (actualPriceBulkSelectedKey && !filtered.some((row) => row.key === actualPriceBulkSelectedKey)) actualPriceBulkSelectedKey = null;
  list.innerHTML = filtered.map((row) => {
    const changed = actualPriceBulkChanged(row);
    return `<button type="button" class="annual-bulk-item-option${row.key === actualPriceBulkSelectedKey ? ' selected' : ''}" role="option" aria-selected="${row.key === actualPriceBulkSelectedKey}" data-actual-price-bulk-select="${escapeHtml(row.key)}"><span class="annual-bulk-item-name">${escapeHtml(row.item_name)}</span><span class="annual-bulk-item-values"><span>Current: ${row.current === null ? 'Not configured' : formatCompactMoney(row.current)}</span>${changed ? `<strong>${escapeHtml(actualPriceBulkDrafts.get(row.key))} · ${actualPriceBulkApplied.has(row.key) ? 'Applied to draft' : 'Needs Apply'}</strong>` : ''}</span></button>`;
  }).join('') || `<div class="annual-bulk-empty">${actualPriceBulkSearch ? 'No recognized items match this search.' : 'No recognized items are available.'}</div>`;
}

function renderActualPriceBulkEditor() {
  const rows = actualPriceBulkRows();
  actualPriceBulkSelectedKey = AnnualBulkEditorModel.reconcileVisibleSelection(rows, actualPriceBulkSearch, actualPriceBulkSelectedKey);
  const row = rows.find((entry) => entry.key === actualPriceBulkSelectedKey);
  const empty = document.getElementById('actualPriceBulkEmpty');
  const form = document.getElementById('actualPriceBulkForm');
  if (!empty || !form) return;
  empty.hidden = Boolean(row);
  form.hidden = !row;
  if (row) {
    document.getElementById('actualPriceBulkSelectedItem').textContent = row.item_name;
    document.getElementById('actualPriceBulkCurrent').textContent = row.current === null ? 'Not configured' : formatCompactMoney(row.current);
    document.getElementById('actualPriceBulkInput').value = actualPriceBulkDrafts.has(row.key) ? actualPriceBulkDrafts.get(row.key) : row.current === null ? '' : String(row.current);
    const changed = actualPriceBulkChanged(row);
    document.getElementById('actualPriceBulkDraftStatus').textContent = !changed ? 'No unsaved change for this item.' : actualPriceBulkApplied.has(row.key) ? 'Price applied to this session draft; not saved yet.' : 'Unsaved edit retained. Apply this price before saving.';
  }
  renderActualPriceBulkList(rows);
  const changed = rows.filter(actualPriceBulkChanged);
  const unapplied = changed.filter((entry) => !actualPriceBulkApplied.has(entry.key));
  document.getElementById('actualPriceBulkSummary').textContent = changed.length ? `${changed.length} price change(s) staged${unapplied.length ? ` · Apply ${unapplied.length} pending price edit(s) before saving` : ''}.` : 'No changes staged.';
  document.getElementById('actualPriceBulkSave').disabled = actualPriceBulkSaving || changed.length === 0 || unapplied.length > 0;
  document.getElementById('actualPriceBulkClose').disabled = actualPriceBulkSaving;
  document.getElementById('actualPriceBulkCancel').disabled = actualPriceBulkSaving;
}

async function openActualPriceBulkEditor() {
  await loadActualPriceData(true);
  actualPriceBulkDrafts.clear();
  actualPriceBulkApplied.clear();
  actualPriceBulkSelectedKey = null;
  actualPriceBulkSearch = '';
  document.getElementById('actualPriceBulkSearch').value = '';
  document.getElementById('actualPriceBulkErrors').hidden = true;
  renderActualPriceBulkEditor();
  const backdrop = document.getElementById('actualPriceBulkBackdrop');
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
}

function closeActualPriceBulkEditor(force = false) {
  if (actualPriceBulkSaving) return;
  const hasChanges = actualPriceBulkRows().some(actualPriceBulkChanged);
  if (!force && hasChanges && !confirm('Discard unsaved Actual Price changes?')) return;
  const backdrop = document.getElementById('actualPriceBulkBackdrop');
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
  actualPriceBulkDrafts.clear();
  actualPriceBulkApplied.clear();
  actualPriceBulkSelectedKey = null;
}

async function exportActualPriceFile(kind) {
  try {
    const result = await window.uniformManager.exportActualPrices(kind);
    if (!result?.canceled && typeof toast === 'function') toast(kind === 'template' ? 'Actual Price template saved.' : 'Actual Prices exported.');
  } catch (error) { showImportError(error.message || 'Could not export Actual Prices.'); }
}

function closeActualPriceImport() {
  const backdrop = document.getElementById('actualPriceImportBackdrop');
  if (backdrop) { backdrop.classList.remove('show'); backdrop.setAttribute('aria-hidden', 'true'); }
  pendingActualPriceImport = null;
}
window.closeActualPriceImport = closeActualPriceImport;

function renderActualPriceImportPreview(importResult) {
  pendingActualPriceImport = importResult;
  const preview = importResult.preview;
  document.getElementById('actualPriceImportSummary').textContent = `${importResult.fileName}: ${preview.valid_count} valid row(s), ${preview.invalid_count} invalid row(s). Global Actual Prices apply per item.`;
  document.getElementById('actualPriceImportRows').innerHTML = preview.rows.map((row) => `<tr>
    <td>${Number(row.row_number)}</td><td>${escapeHtml(row.item_name || '')}</td><td>${escapeHtml(row.unit || '—')}</td>
    <td>${row.existing_price === null ? '—' : formatCompactMoney(row.existing_price)}</td>
    <td>${row.imported_price === null ? '—' : formatCompactMoney(row.imported_price)}</td><td>${escapeHtml(row.action)}</td>
    <td>${row.valid ? '<span class="text-green">Valid</span>' : '<span class="text-red">Invalid</span>'}</td><td>${escapeHtml(row.error_message || '')}</td>
  </tr>`).join('');
  document.getElementById('actualPriceImportMessage').textContent = 'Confirm to commit valid rows. Invalid rows will be reported and rejected.';
  document.getElementById('confirmActualPriceImport').disabled = preview.valid_count === 0;
  const backdrop = document.getElementById('actualPriceImportBackdrop');
  backdrop.classList.add('show'); backdrop.setAttribute('aria-hidden', 'false');
}

async function refreshEntitlementsStateAfterFailure() {
  try {
    state = await window.uniformManager.getState({ distributionLimit });
    render();
    setView("policies");
  } catch (_) {
    // Keep the original operation error visible if the refresh also fails.
  }
}

function renderPolicies() {
  const modeSelect = document.getElementById("reviewCalculationMode");
  if (modeSelect) modeSelect.value = state.reviewQueueCalculationMode || "item_annual";
  const modeStatus = document.getElementById("reviewCalculationModeStatus");
  if (modeStatus) modeStatus.textContent = `Current mode: ${({ item_annual: "Annual limit across all units", unit_wise: "Separate limit for each unit", combined: "Combined (annual and unit limits)" })[modeSelect?.value || state.reviewQueueCalculationMode] || "Annual limit across all units"}`;

  renderAnnualBulkEditor();

  const missingRates = state.missingDeductionRates || [];
  const missingRatesPanel = document.getElementById('missingRatesPanel');
  if (missingRatesPanel) missingRatesPanel.hidden = !missingRates.length;
  const missingRatesSummary = document.getElementById('missingRatesSummary');
  if (missingRatesSummary) missingRatesSummary.textContent = `${missingRates.length} item/unit rate(s) missing or zero in pending reviews.`;
  const modeNote = document.getElementById('unitAllowanceModeNote');
  if (modeNote) modeNote.textContent = (state.reviewQueueCalculationMode || 'item_annual') === 'item_annual'
    ? 'Unit free quantity is saved but not used in Annual limit mode.'
    : 'Unit free quantity is used in the current calculation mode.';
  renderTableRows("missingDeductionRateRows", missingRates, (row) => `
    <tr><td>${text(row.item_name)}</td><td>${text(row.unit)}</td><td>${Number(row.pending_qty)}</td><td>
      <button type="button" data-configure-rate-unit="${escapeHtml(row.unit)}" data-configure-rate-item="${escapeHtml(row.item_name)}">Configure Rate</button>
    </td></tr>
  `, "No missing deduction rates in pending reviews.", 4);

  const suggestions = state.missingPolicySuggestions || [];
  const missingAnnualPanel = document.getElementById("missingAnnualPanel");
  if (missingAnnualPanel) missingAnnualPanel.hidden = !suggestions.length;
  renderTableRows("missingPolicyRows", suggestions, (row) => `
    <tr>
      <td>All Units</td>
      <td>${text(row.item_name)}</td>
      <td>${Number(row.financial_year) >= 1900 && Number(row.financial_year) <= 9998 ? `FY ${text(row.financial_year)}-${String((Number(row.financial_year) + 1) % 100).padStart(2, "0")}` : "Unknown FY"}</td>
      <td>${text(row.case_count)}</td>
      <td>${text(row.sample_employee_code)} - ${text(row.sample_employee_name)}</td>
      <td>
        <button
          data-use-missing-annual-policy="1"
          data-fy="${Number(row.financial_year) >= 1900 && Number(row.financial_year) <= 9998 ? Number(row.financial_year) : ""}"
          data-item="${escapeHtml(row.item_name || "")}"
          data-case-count="${Number(row.case_count) || 0}"
          data-sample-employee-code="${escapeHtml(row.sample_employee_code || "")}"
          data-suggestion-fingerprint="${escapeHtml(row.suggestion_fingerprint || "")}">
          Create Annual Policy
        </button>
      </td>
    </tr>
  `, "No missing annual policy suggestions.", 6);

  const search = normalizeSearch(policySearch);
  const unitMap = new Map();
  state.policies.forEach((policy) => {
    const unit = policy.unit || "No Unit";
    if (!unitMap.has(unit)) unitMap.set(unit, []);
    unitMap.get(unit).push(policy);
  });
  const unitRows = [...unitMap.entries()]
    .map(([unit, policies]) => ({
      unit,
      policies: sortByText(policies, (policy) => policy.item_name),
      searchText: [unit, ...policies.map((policy) => `${policy.item_name} ${policy.yearly_entitlement} ${policy.item_cost}`)]
        .join(" ")
        .toLowerCase(),
    }))
    .filter((row) => !search || row.searchText.includes(search))
    .sort((a, b) => a.unit.localeCompare(b.unit));

  if (!selectedPolicyUnit || !unitRows.some((row) => row.unit === selectedPolicyUnit)) {
    selectedPolicyUnit = unitRows[0]?.unit || null;
  }

  document.getElementById("policyUnitList").innerHTML = unitRows.map((row) => {
    const excessCount = row.policies.filter((policy) => Number(policy.yearly_entitlement || 0) === 0).length;
    return `
      <button class="unit-list-item ${row.unit === selectedPolicyUnit ? "active" : ""}" data-policy-unit="${escapeHtml(row.unit)}">
        <span>${escapeHtml(row.unit)}</span>
        <small>${row.policies.length} policies${excessCount ? ` | ${excessCount} at 0` : ""}</small>
      </button>
    `;
  }).join("") || `<div class="empty unit-empty">No units match this search.</div>`;

  const selectedPolicies = selectedPolicyUnit
    ? (unitMap.get(selectedPolicyUnit) || []).filter((policy) => {
        if (!search) return true;
        return `${policy.unit} ${policy.item_name} ${policy.yearly_entitlement} ${policy.item_cost}`.toLowerCase().includes(search);
      })
    : [];

  document.getElementById("selectedPolicyUnitTitle").textContent = selectedPolicyUnit || "Policies";
  document.getElementById("selectedPolicyUnitSubtitle").textContent = selectedPolicyUnit
    ? `${selectedPolicies.length} visible policies for ${selectedPolicyUnit}.`
    : "Choose a unit/client to view policies.";

  renderTableRows("policyRows", selectedPolicies, (row) => `
    <tr>
      <td>${text(row.item_name)}</td>
      <td>${text(row.yearly_entitlement)}</td>
      <td>${formatCompactMoney(row.item_cost)}</td>
      <td>
        <div class="row-actions">
          <button data-edit-policy="${row.id}">Edit</button>
          <button class="danger" data-delete-policy="${row.id}">Delete</button>
        </div>
      </td>
    </tr>
  `, "No policy records found for this unit.", 4);

  if (typeof renderManagementToolsSection === "function") {
    renderManagementToolsSection();
  }
  if (!actualPriceData) loadActualPriceData().catch((error) => {
    const status = document.getElementById('actualPricesStatus');
    if (status) status.textContent = error.message || 'Could not load Actual Prices.';
  });
}

document.getElementById("policySearch")?.addEventListener("input", (event) => {
  policySearch = event.target.value;
  renderPolicies();
});

document.getElementById('annualBulkFinancialYear')?.addEventListener('change', (event) => {
  if (annualBulkHasUnsavedChanges() && !confirm('Discard unsaved annual quantity edits?')) {
    event.target.value = String(selectedAnnualBulkYear ?? '');
    return;
  }
  selectedAnnualBulkYear = Number(event.target.value) || null;
  annualBulkDrafts.clear();
  annualBulkAppliedDrafts.clear();
  annualBulkSelectedKeys.clear();
  document.getElementById('annualBulkErrors').hidden = true;
  renderAnnualBulkEditor();
});

document.getElementById('annualBulkEditBtn')?.addEventListener('click', () => {
  if (selectedAnnualBulkYear === null) return;
  openAnnualBulkModal();
});

document.getElementById('annualBulkSearch')?.addEventListener('input', (event) => {
  annualBulkSearch = event.target.value;
  renderAnnualBulkSelection();
});

document.getElementById('annualBulkItemList')?.addEventListener('change', (event) => {
  const checkbox = event.target.closest('[data-annual-bulk-select]');
  if (!checkbox || annualBulkSaving) return;
  annualBulkSelectedKeys = AnnualBulkEditorModel.setSelected(
    annualBulkSelectedKeys, checkbox.dataset.annualBulkSelect, checkbox.checked,
  );
  document.getElementById('annualBulkErrors').hidden = true;
  renderAnnualBulkSelection();
});

document.getElementById('annualBulkSelectMatchingBtn')?.addEventListener('click', () => {
  if (annualBulkSaving) return;
  annualBulkSelectedKeys = AnnualBulkEditorModel.selectMatching(
    annualBulkSelectedKeys, [...annualBulkItemRows.values()], annualBulkSearch,
  );
  renderAnnualBulkSelection();
});

document.getElementById('annualBulkClearSelectionBtn')?.addEventListener('click', () => {
  if (annualBulkSaving) return;
  annualBulkSelectedKeys.clear();
  renderAnnualBulkSelection();
});

function applyAnnualBulkQuantityToSelection() {
  const input = document.getElementById('annualBulkQuantityInput');
  const errorBox = document.getElementById('annualBulkErrors');
  if (annualBulkSaving) return false;
  try {
    const result = AnnualBulkEditorModel.applyCommonQuantity(
      annualBulkDrafts, annualBulkAppliedDrafts, annualBulkSelectedKeys, annualBulkItemRows, input.value,
    );
    errorBox.hidden = true;
    const status = document.getElementById('annualBulkSelectedSummary');
    if (status) status.textContent = `Staged quantity ${result.quantity} for ${result.count} selected item(s). Search and select more items to stage another group.`;
    renderAnnualBulkItemList();
    updateAnnualBulkDraftSummary();
    return true;
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
    input.focus();
    return false;
  }
}

document.getElementById('annualBulkApplySelectedBtn')?.addEventListener('click', applyAnnualBulkQuantityToSelection);

document.getElementById('annualBulkQuantityInput')?.addEventListener('keydown', (event) => {
  AnnualBulkEditorModel.applyOnEnter(event, applyAnnualBulkQuantityToSelection);
});

document.getElementById('annualBulkSaveBtn')?.addEventListener('click', async () => {
  if (annualBulkSaving) return;
  const errorBox = document.getElementById('annualBulkErrors');
  const changedRows = [...annualBulkItemRows.values()].filter(annualPolicyDraftChanged);
  if (!changedRows.length) {
    errorBox.textContent = 'No quantities have changed.';
    errorBox.hidden = false;
    return;
  }
  let rows;
  try {
    rows = changedRows.map((row) => ({
      item_name: row.item_name,
      allowed_quantity: validateAnnualBulkQuantity(annualBulkDrafts.get(row.key), row.item_name),
    }));
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
    return;
  }
  errorBox.hidden = true;
  annualBulkSaving = true;
  updateAnnualBulkDraftSummary();
  const savedYear = selectedAnnualBulkYear;
  try {
    startProgress();
    const result = await window.uniformManager.bulkUpdateAnnualPolicies({ financial_year: savedYear, rows });
    state = result.state;
    if (result.recalculationRequired) await refreshReviewQueueAfterPolicyChange();
    stopProgress();
    annualBulkDrafts.clear();
    annualBulkAppliedDrafts.clear();
    closeAnnualBulkModal({ force: true });
    render();
    setView('policies');
    const status = document.getElementById('annualBulkStatus');
    if (status) status.textContent = `Saved ${result.saved} item quantity row(s) for FY ${savedYear}; ${result.changed} changed, ${result.inserted} created. ${result.recalculationRequired ? `Review Queue recalculated (${result.generated} new pending group(s)).` : 'No review recalculation was needed.'}`;
    toast(`Saved ${result.changed} annual item quantity change(s).`);
  } catch (error) {
    stopProgress();
    await refreshEntitlementsStateAfterFailure();
    errorBox.textContent = error.message || 'Annual item quantities could not be saved.';
    errorBox.hidden = false;
  } finally {
    annualBulkSaving = false;
    updateAnnualBulkDraftSummary();
  }
});

document.getElementById('annualBulkCancelBtn')?.addEventListener('click', () => closeAnnualBulkModal());
document.getElementById('annualBulkCloseBtn')?.addEventListener('click', () => closeAnnualBulkModal());
document.getElementById('annualBulkModal')?.addEventListener('click', (event) => {
  if (event.target.id === 'annualBulkModal') closeAnnualBulkModal();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && document.getElementById('annualBulkModal')?.classList.contains('show')) {
    event.preventDefault();
    closeAnnualBulkModal();
  }
});

document.getElementById('annualBulkDownloadBtn')?.addEventListener('click', () => {
  const year = selectedAnnualBulkYear;
  if (year === null) return;
  const policies = new Map((state.annualPolicies || []).filter((row) => Number(row.financial_year) === year)
    .map((row) => [annualPolicyKey(row.item_name), Number(row.allowed_quantity || 0)]));
  const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const content = [['Item', 'Allowed Quantity'], ...entitlementOptionValues('items').map((item) => [item, policies.get(annualPolicyKey(item)) ?? 0])]
    .map((row) => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `annual-item-entitlements-FY-${year}.csv`;
  link.click();
  URL.revokeObjectURL(url);
});

document.getElementById('annualBulkUploadBtn')?.addEventListener('click', () => document.getElementById('annualBulkCsvInput')?.click());
document.getElementById('annualBulkCsvInput')?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  const errorBox = document.getElementById('annualBulkErrors');
  try {
    const validation = window.AnnualPolicyCsv.validate(await file.text(), entitlementOptionValues('items'));
    if (validation.errors.length) throw new Error(validation.errors.join('\n'));
    renderAnnualBulkEditor();
    annualBulkDrafts.clear();
    annualBulkAppliedDrafts.clear();
    const rowsByItem = new Map([...annualBulkItemRows.values()].map((row) => [annualPolicyKey(row.item_name), row]));
    validation.rows.forEach((entry) => {
      const row = rowsByItem.get(annualPolicyKey(entry.item_name));
      if (!row) throw new Error(`Item “${entry.item_name}” is no longer recognized. Refresh the item list and try again.`);
      annualBulkDrafts.set(row.key, String(entry.allowed_quantity));
      annualBulkAppliedDrafts.add(row.key);
    });
    errorBox.hidden = true;
    openAnnualBulkModal({ keepDrafts: true });
    const status = document.getElementById('annualBulkStatus');
    if (status) status.textContent = `Loaded ${validation.rows.length} validated item quantity row(s) from ${file.name}; review and save to apply.`;
  } catch (error) {
    const status = document.getElementById('annualBulkStatus');
    if (status) status.textContent = error.message || 'Could not load annual quantity CSV.';
  }
});

document.getElementById('actualPriceSearch')?.addEventListener('input', renderActualPriceTable);
document.getElementById('bulkEditActualPrices')?.addEventListener('click', () => {
  openActualPriceBulkEditor().catch((error) => {
    const status = document.getElementById('actualPricesStatus');
    if (status) status.textContent = error.message || 'Could not open Actual Price bulk editor.';
  });
});
document.getElementById('addActualPriceRow')?.addEventListener('click', async () => {
  try { await loadActualPriceData(); actualPricesEditMode = true; document.getElementById('bulkEditActualPrices').textContent = 'Stop Editing'; document.getElementById('saveActualPrices').disabled = false; actualPriceDraftRows.push({ item_name: '', actual_price: '', existing: false }); renderActualPriceTable(); }
  catch (error) { showImportError(error.message || 'Could not load item options.'); }
});
document.getElementById('actualPriceRows')?.addEventListener('click', (event) => {
  const deleteButton = event.target.closest('[data-delete-actual-price]');
  if (deleteButton) {
    const itemName = deleteButton.dataset.deleteActualPrice;
    if (!confirm(`Delete the Actual Price for ${itemName}? The recognized item and its policies and history will remain.`)) return;
    deleteButton.disabled = true;
    window.uniformManager.deleteActualItemPrice(itemName).then((result) => {
      actualPriceData = result.data;
      actualPriceDraftRows = (actualPriceData.prices || []).map((row) => ({ item_name: row.item_name, actual_price: String(row.actual_price), existing: true }));
      renderActualPriceTable();
      const status = document.getElementById('actualPricesStatus');
      if (status) status.textContent = `Actual Price for ${itemName} deleted.`;
      if (typeof toast === 'function') toast(`Actual Price deleted for ${itemName}.`);
    }).catch((error) => {
      deleteButton.disabled = false;
      const status = document.getElementById('actualPricesStatus');
      if (status) status.textContent = error.message || `Could not delete Actual Price for ${itemName}.`;
    });
    return;
  }
  if (!actualPricesEditMode) return;
  const button = event.target.closest('[data-remove-actual-price-row]');
  if (!button) return;
  const row = button.closest('tr');
  actualPriceDraftRows.splice(Number(row.dataset.actualPriceIndex), 1);
  renderActualPriceTable();
});

document.getElementById('actualPriceBulkSearch')?.addEventListener('input', (event) => {
  actualPriceBulkSearch = event.target.value;
  renderActualPriceBulkEditor();
});
document.getElementById('actualPriceBulkList')?.addEventListener('click', (event) => {
  const option = event.target.closest('[data-actual-price-bulk-select]');
  if (!option) return;
  actualPriceBulkSelectedKey = option.dataset.actualPriceBulkSelect;
  document.getElementById('actualPriceBulkErrors').hidden = true;
  renderActualPriceBulkEditor();
});
document.getElementById('actualPriceBulkInput')?.addEventListener('input', (event) => {
  if (!actualPriceBulkSelectedKey) return;
  actualPriceBulkDrafts.set(actualPriceBulkSelectedKey, event.target.value);
  actualPriceBulkApplied.delete(actualPriceBulkSelectedKey);
  renderActualPriceBulkEditor();
});
function applyActualPriceBulkValue() {
  const row = actualPriceBulkRows().find((entry) => entry.key === actualPriceBulkSelectedKey);
  const input = document.getElementById('actualPriceBulkInput');
  const error = document.getElementById('actualPriceBulkErrors');
  if (!row) {
    error.textContent = 'Select an item from the search results first.';
    error.hidden = false;
    return false;
  }
  try {
    const value = AnnualBulkEditorModel.parsePrice(input.value, row.item_name);
    actualPriceBulkDrafts.set(row.key, String(value));
    actualPriceBulkApplied.add(row.key);
    error.hidden = true;
    renderActualPriceBulkEditor();
    return true;
  } catch (reason) {
    error.textContent = reason.message;
    error.hidden = false;
    input.focus();
    return false;
  }
}
document.getElementById('actualPriceBulkForm')?.addEventListener('submit', (event) => {
  event.preventDefault();
  applyActualPriceBulkValue();
});
document.getElementById('actualPriceBulkInput')?.addEventListener('keydown', (event) => {
  AnnualBulkEditorModel.applyOnEnter(event, applyActualPriceBulkValue);
});
document.getElementById('actualPriceBulkSave')?.addEventListener('click', async () => {
  const error = document.getElementById('actualPriceBulkErrors');
  const changed = actualPriceBulkRows().filter(actualPriceBulkChanged);
  const unapplied = changed.filter((row) => !actualPriceBulkApplied.has(row.key));
  if (unapplied.length) {
    error.textContent = `Apply the price for: ${unapplied.map((row) => row.item_name).join(', ')}.`;
    error.hidden = false;
    return;
  }
  if (!changed.length) return;
  let rows;
  try {
    rows = changed.map((row) => ({ item_name: row.item_name, actual_price: AnnualBulkEditorModel.parsePrice(actualPriceBulkDrafts.get(row.key), row.item_name) }));
  } catch (reason) {
    error.textContent = reason.message;
    error.hidden = false;
    return;
  }
  actualPriceBulkSaving = true;
  renderActualPriceBulkEditor();
  try {
    const result = await window.uniformManager.saveActualItemPrices(rows);
    actualPriceData = result.data;
    actualPriceDraftRows = (actualPriceData.prices || []).map((row) => ({ item_name: row.item_name, actual_price: String(row.actual_price), existing: true }));
    actualPriceBulkDrafts.clear();
    actualPriceBulkApplied.clear();
    actualPriceBulkSaving = false;
    renderActualPriceTable();
    closeActualPriceBulkEditor(true);
    const status = document.getElementById('actualPricesStatus');
    if (status) status.textContent = `Saved ${result.inserted} new, ${result.updated} updated, and ${result.skipped} unchanged Actual Price record(s).`;
    if (typeof toast === 'function') toast('Actual Prices saved. Deduction Rates were not changed.');
  } catch (reason) {
    actualPriceBulkSaving = false;
    error.textContent = reason.message || 'Could not save Actual Prices. Your staged changes are preserved.';
    error.hidden = false;
    renderActualPriceBulkEditor();
  }
});
document.getElementById('actualPriceBulkClose')?.addEventListener('click', () => closeActualPriceBulkEditor());
document.getElementById('actualPriceBulkCancel')?.addEventListener('click', () => closeActualPriceBulkEditor());
document.getElementById('actualPriceBulkBackdrop')?.addEventListener('click', (event) => {
  if (event.target.id === 'actualPriceBulkBackdrop') closeActualPriceBulkEditor();
});
document.getElementById('actualPriceRows')?.addEventListener('change', (event) => {
  const row = event.target.closest('tr[data-actual-price-index]');
  if (!row) return;
  const draft = actualPriceDraftRows[Number(row.dataset.actualPriceIndex)];
  if (event.target.matches('.actual-price-item')) draft.item_name = event.target.value;
  if (event.target.matches('.actual-price-value')) draft.actual_price = event.target.value;
});
document.getElementById('actualPriceRows')?.addEventListener('input', (event) => {
  if (!event.target.matches('.actual-price-value')) return;
  const row = event.target.closest('tr[data-actual-price-index]');
  if (row) actualPriceDraftRows[Number(row.dataset.actualPriceIndex)].actual_price = event.target.value;
});
document.getElementById('actualPricesForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!actualPricesEditMode) return;
  const status = document.getElementById('actualPricesStatus');
  const button = document.getElementById('saveActualPrices');
  const rows = actualPriceDraftRows.map((draft) => ({ item_name: draft.item_name, actual_price: draft.actual_price }))
    .filter((row) => row.item_name || row.actual_price !== '');
  if (!rows.length) { if (status) status.textContent = 'Enter or select at least one item price.'; return; }
  const seen = new Set();
  for (const row of rows) {
    const key = String(row.item_name || '').trim().toLowerCase();
    const price = row.actual_price === '' ? NaN : Number(row.actual_price);
    if (!key || !actualPriceData?.items?.some((item) => item.toLowerCase() === key)) { if (status) status.textContent = 'Select every item from the existing item master.'; return; }
    if (seen.has(key)) { if (status) status.textContent = 'Each item can appear only once in a bulk edit.'; return; }
    if (!Number.isFinite(price) || price < 0) { if (status) status.textContent = 'Every Actual Price must be a valid non-negative number.'; return; }
    seen.add(key);
  }
  button.disabled = true;
  try {
    const result = await window.uniformManager.saveActualItemPrices(rows);
    actualPriceData = result.data;
    actualPriceDraftRows = (actualPriceData.prices || []).map((row) => ({ item_name: row.item_name, actual_price: String(row.actual_price), existing: true }));
    actualPricesEditMode = false;
    document.getElementById('bulkEditActualPrices').textContent = 'Bulk Edit';
    document.getElementById('addActualPriceRow').disabled = false;
    button.disabled = true;
    renderActualPriceTable();
    if (status) status.textContent = `Saved: ${result.inserted} inserted, ${result.updated} updated, ${result.skipped} unchanged, ${result.rejected} rejected.`;
    if (typeof toast === 'function') toast('Actual Item Prices saved. Deduction rates and inventory quantities were not changed.');
  } catch (error) { if (status) status.textContent = error.message || 'Could not save Actual Prices.'; }
  finally { button.disabled = !actualPricesEditMode; }
});
document.getElementById('cancelActualPriceEdits')?.addEventListener('click', () => {
  actualPriceDraftRows = (actualPriceData?.prices || []).map((row) => ({ item_name: row.item_name, actual_price: String(row.actual_price), existing: true }));
  actualPricesEditMode = false;
  document.getElementById('bulkEditActualPrices').textContent = 'Bulk Edit';
  document.getElementById('saveActualPrices').disabled = true;
  document.getElementById('addActualPriceRow').disabled = false;
  renderActualPriceTable();
  const status = document.getElementById('actualPricesStatus'); if (status) status.textContent = 'Unsaved changes cancelled.';
});
document.getElementById('downloadActualPriceTemplate')?.addEventListener('click', () => exportActualPriceFile('template'));
document.getElementById('exportActualPrices')?.addEventListener('click', () => exportActualPriceFile('export'));
document.getElementById('bulkImportActualPrices')?.addEventListener('click', async () => {
  try {
    const result = await window.uniformManager.chooseActualPriceImport();
    if (!result.canceled) renderActualPriceImportPreview(result);
  } catch (error) { showImportError(error.message || 'Actual Price import failed.'); }
});
document.getElementById('confirmActualPriceImport')?.addEventListener('click', async () => {
  if (!pendingActualPriceImport) return;
  const button = document.getElementById('confirmActualPriceImport');
  button.disabled = true;
  try {
    const rows = pendingActualPriceImport.preview.rows.map((row) => ({ item_name: row.item_name, actual_price: row.imported_price, unit: row.unit, row_number: row.row_number }));
    const result = await window.uniformManager.saveActualItemPrices(rows);
    actualPriceData = result.data;
    actualPriceDraftRows = (actualPriceData.prices || []).map((row) => ({ item_name: row.item_name, actual_price: String(row.actual_price), existing: true }));
    actualPricesEditMode = false;
    document.getElementById('bulkEditActualPrices').textContent = 'Bulk Edit';
    document.getElementById('saveActualPrices').disabled = true;
    renderActualPriceTable();
    document.getElementById('actualPriceImportMessage').textContent = `Committed: ${result.inserted} inserted, ${result.updated} updated, ${result.skipped} unchanged, ${result.rejected} rejected.`;
    if (typeof toast === 'function') toast(`Actual Price import complete: ${result.inserted} inserted, ${result.updated} updated, ${result.rejected} rejected.`);
    setTimeout(closeActualPriceImport, 900);
  } catch (error) { document.getElementById('actualPriceImportMessage').textContent = error.message || 'Import commit failed; database changes were rolled back.'; }
  finally { button.disabled = false; }
});
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-close-actual-price-import]') || event.target.id === 'actualPriceImportBackdrop') closeActualPriceImport();
});

document.getElementById("policyForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!desktopApi) return showImportError("Works only in Desktop App.");
  try {
    const form = event.currentTarget;
    const unit = requireEntitlementOption(form.elements.unit, "units", "a unit/client");
    const itemName = requireEntitlementOption(form.elements.item_name, "items", "an item");
    const policy = {
      id: editingPolicyId || form.elements.id.value || "",
      unit,
      item_name: itemName,
      yearly_entitlement: form.elements.yearly_entitlement.value,
      item_cost: form.elements.item_cost.value,
    };
    startProgress();
    const result = await window.uniformManager.upsertPolicy(policy);
    state = result.state;
    await refreshReviewQueueAfterPolicyChange();
    stopProgress();
    
    selectedPolicyUnit = policy.unit || selectedPolicyUnit;
    setPolicyEditMode(null);
    form.reset();
    render();
    setView("policies");
    toast(`Policy saved. Review queue recalculated: ${result.generated} pending rows.`);
  } catch (error) {
    stopProgress();
    await refreshEntitlementsStateAfterFailure();
    showImportError(error.message || "Policy save failed.");
  }
});

document.getElementById("cancelPolicyEditBtn")?.addEventListener("click", () => {
  setPolicyEditMode(null);
  document.getElementById("policyForm").reset();
  toast("Policy form cleared.");
});

document.getElementById("annualPolicyForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!desktopApi) return showImportError("Works only in Desktop App.");
  const form = event.currentTarget;
  try {
    const itemName = requireEntitlementOption(form.elements.item_name, "items", "an item");
    const financialYear = requireEntitlementOption(form.elements.financial_year, "financialYears", "a financial year");
    const policy = { id: form.elements.id.value || "", item_name: itemName, financial_year: financialYear, allowed_quantity: form.elements.allowed_quantity.value, status: "Active" };
    startProgress();
    const suggestionContext = form.dataset.missingAnnualSuggestion ? JSON.parse(form.dataset.missingAnnualSuggestion) : null;
    const result = suggestionContext
      ? await window.uniformManager.createAnnualPolicyFromSuggestion({ policy, expected: suggestionContext })
      : await window.uniformManager.upsertAnnualPolicy(policy);
    state = result.state;
    await refreshReviewQueueAfterPolicyChange();
    stopProgress();
    form.reset();
    delete form.dataset.missingAnnualSuggestion;
    render(); setView("policies");
    toast(`Annual policy saved. Review queue recalculated: ${result.generated} pending rows.`);
  } catch (error) { stopProgress(); await refreshEntitlementsStateAfterFailure(); showImportError(error.message || "Annual policy save failed."); }
});

document.getElementById("cancelAnnualPolicyEditBtn")?.addEventListener("click", () => {
  const form = document.getElementById("annualPolicyForm");
  form?.reset();
  if (form) delete form.dataset.missingAnnualSuggestion;
});

document.getElementById("reviewCalculationModeForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!desktopApi) return showImportError("Works only in Desktop App.");
  const selectedMode = document.getElementById("reviewCalculationMode")?.value || "item_annual";
  try {
    startProgress();
    const result = await window.uniformManager.setReviewQueueCalculationMode(selectedMode);
    state = result.state;
    await refreshReviewQueueAfterPolicyChange();
    stopProgress();
    render();
    setView("policies");
    const modeName = ({ item_annual: "Annual limit across all units", unit_wise: "Separate limit for each unit", combined: "Combined (annual and unit limits)" })[selectedMode];
    toast(`${modeName} mode applied. Review Queue recalculated: ${result.generated} pending rows.`);
  } catch (error) {
    stopProgress();
    await refreshEntitlementsStateAfterFailure();
    showImportError(error.message || "Calculation mode could not be applied.");
  }
});

document.addEventListener("click", async (event) => {
  const editAnnualButton = event.target.closest("[data-edit-annual-policy]");
  if (editAnnualButton) {
    const policy = (state.annualPolicies || []).find((row) => String(row.id) === editAnnualButton.dataset.editAnnualPolicy);
    if (policy) { revealAnnualPolicyForm(); const form = document.getElementById("annualPolicyForm"); delete form.dataset.missingAnnualSuggestion; form.elements.id.value = policy.id; form.elements.item_name.value = policy.item_name; form.elements.financial_year.value = policy.financial_year; form.elements.allowed_quantity.value = policy.allowed_quantity; form.elements.item_name.focus(); }
    return;
  }
  const deleteAnnualButton = event.target.closest("[data-delete-annual-policy]");
  if (deleteAnnualButton) {
    const policy = (state.annualPolicies || []).find((row) => String(row.id) === deleteAnnualButton.dataset.deleteAnnualPolicy);
    if (!confirm(`Delete annual policy ${policy?.item_name || ""} FY ${policy?.financial_year || ""}?`)) return;
    try { startProgress(); const result = await window.uniformManager.deleteAnnualPolicy(deleteAnnualButton.dataset.deleteAnnualPolicy); state = result.state; await refreshReviewQueueAfterPolicyChange(); stopProgress(); render(); setView("policies"); toast(`Annual policy deleted. Review queue recalculated: ${result.generated} pending rows.`); }
    catch (error) { stopProgress(); await refreshEntitlementsStateAfterFailure(); showImportError(error.message || "Annual policy delete failed."); }
    return;
  }
  const editPolicyButton = event.target.closest("[data-edit-policy]");
  if (editPolicyButton) {
    const policy = state.policies.find((row) => String(row.id) === editPolicyButton.dataset.editPolicy);
    if (policy) {
      const form = document.getElementById("policyForm");
      setPolicyEditMode(policy.id);
      form.querySelector('[name="id"]').value = policy.id;
      form.elements.unit.value = policy.unit || "";
      form.elements.item_name.value = policy.item_name || "";
      form.elements.yearly_entitlement.value = policy.yearly_entitlement || 0;
      form.elements.item_cost.value = policy.item_cost || 0;
      selectedPolicyUnit = policy.unit || selectedPolicyUnit;
      setView("policies");
      selectRulesTab("rates");
      form.elements.item_name.focus();
      toast("Policy loaded for editing.");
    }
    return;
  }

  const deletePolicyButton = event.target.closest("[data-delete-policy]");
  if (deletePolicyButton) {
    const policy = state.policies.find((row) => String(row.id) === deletePolicyButton.dataset.deletePolicy);
    const label = policy ? `${policy.unit} - ${policy.item_name}` : `#${deletePolicyButton.dataset.deletePolicy}`;
    if (!confirm(`Delete policy ${label}?`)) return;
    try {
      startProgress();
      const result = await window.uniformManager.deletePolicy(deletePolicyButton.dataset.deletePolicy);
      state = result.state;
      await refreshReviewQueueAfterPolicyChange();
      stopProgress();
      render();
      toast(`Policy deleted. Review queue recalculated: ${result.generated} pending rows.`);
    } catch (error) {
      stopProgress();
      await refreshEntitlementsStateAfterFailure();
      showImportError(error.message || "Policy delete failed.");
    }
    return;
  }

  const configureRate = event.target.closest("[data-configure-rate-unit]");
  if (configureRate) {
    const unit = configureRate.dataset.configureRateUnit;
    const item = configureRate.dataset.configureRateItem;
    const key = value => String(value || '').trim().toLowerCase();
    const existing = (state.policies || []).filter(row => key(row.unit) === key(unit) && key(row.item_name) === key(item)).sort((a, b) => Number(b.id) - Number(a.id))[0];
    const form = document.getElementById("policyForm");
    form.reset();
    setPolicyEditMode(existing?.id || null);
    form.elements.id.value = existing?.id || '';
    form.elements.unit.value = existing?.unit || unit;
    form.elements.item_name.value = existing?.item_name || item;
    form.elements.yearly_entitlement.value = existing ? existing.yearly_entitlement : '';
    form.elements.item_cost.value = '';
    selectedPolicyUnit = unit;
    selectRulesTab("rates");
    form.scrollIntoView({ block: 'center' });
    (existing ? form.elements.item_cost : form.elements.yearly_entitlement).focus();
    return;
  }

  const missingPolicyButton = event.target.closest("[data-use-missing-policy]");
  if (missingPolicyButton) {
    const form = document.getElementById("policyForm");
    setPolicyEditMode(null);
    form.reset();
    form.elements.unit.value = missingPolicyButton.dataset.unit || "";
    form.elements.item_name.value = missingPolicyButton.dataset.item || "";
    form.elements.yearly_entitlement.value = 0;
    form.elements.item_cost.value = 0;
    selectedPolicyUnit = missingPolicyButton.dataset.unit || selectedPolicyUnit;
    setView("policies");
    selectRulesTab("rates");
    form.elements.yearly_entitlement.focus();
    toast("Missing policy loaded. Enter allowed qty and cost, then save.");
    return;
  }

  const missingAnnualPolicyButton = event.target.closest("[data-use-missing-annual-policy]");
  if (missingAnnualPolicyButton) {
    const form = document.getElementById("annualPolicyForm");
    if (form) {
      setView("policies");
      revealAnnualPolicyForm();
      form.reset();
      form.elements.id.value = "";
      form.elements.item_name.value = missingAnnualPolicyButton.dataset.item || "";
      form.elements.financial_year.value = missingAnnualPolicyButton.dataset.fy || "";
      form.elements.allowed_quantity.value = 0;
      form.dataset.missingAnnualSuggestion = JSON.stringify({
        case_count: Number(missingAnnualPolicyButton.dataset.caseCount || 0),
        sample_employee_code: missingAnnualPolicyButton.dataset.sampleEmployeeCode || "",
        suggestion_fingerprint: missingAnnualPolicyButton.dataset.suggestionFingerprint || "",
      });
      form.elements.allowed_quantity.focus();
    }
    setView("policies");
    toast("Enter the annual allowed quantity, then save.");
    return;
  }

  const policyUnitButton = event.target.closest("[data-policy-unit]");
  if (policyUnitButton) {
    selectedPolicyUnit = policyUnitButton.dataset.policyUnit || null;
    renderPolicies();
    return;
  }
});

// ==========================================================
// MANAGEMENT TOOLS SECTION 
// ==========================================================

window.ManagementToolsContext = window.ManagementToolsContext || {
    selectedUnits: new Set(),
    allUnits: [],
    initialized: false
};

function initManagementToolsUI() {
  if (window.ManagementToolsContext.initialized) return;
  const policiesView = document.getElementById("policies");
  if (!policiesView) return;

  const toolsHtml = `
      <div class="modal-backdrop" id="managementToolsPanel" aria-hidden="true">
        <section class="modal rules-bulk-modal" role="dialog" aria-modal="true" aria-labelledby="bulkUpdateTitle">
          <header class="modal-header">
            <div><h3 id="bulkUpdateTitle">Bulk Update by Unit</h3><p>Apply one item's rate or allowance to selected units.</p></div>
            <button type="button" class="secondary" id="closeBulkUpdateBtn" aria-label="Close bulk update">✕</button>
          </header>
          <div class="rules-bulk-body">
                      <form id="bulkUpdateForm" style="display: grid; gap: 16px;">
                          <div class="rules-bulk-fields">
                              <label style="display: grid; gap: 6px; color: var(--muted); font-weight: 600;">
                                  Item
                                  <select id="bulkUpdateItemSelect" required style="width: 100%;">
                                      <option value="">Select Item...</option>
                                  </select>
                              </label>
                              <label style="display: grid; gap: 6px; color: var(--muted); font-weight: 600;">
                                  Deduction Rate (₹)
                                  <input type="number" id="bulkUpdatePrice" min="0" step="0.01" />
                              </label>
                              <label style="display: grid; gap: 6px; color: var(--muted); font-weight: 600;">
                                  Unit Free Quantity
                                  <input type="number" id="bulkUpdateQty" min="0" step="1" />
                              </label>
                          </div>
                          
                          <div class="rules-bulk-options">
                              <strong style="color: var(--muted);">Update Options:</strong>
                              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; color: var(--ink);">
                                  <input type="checkbox" id="chkUpdatePrice" value="1" /> Update Deduction Rate
                              </label>
                              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; color: var(--ink);">
                                  <input type="checkbox" id="chkUpdateQty" value="1" /> Update Allowed Quantity
                              </label>
                          </div>

                          <label style="display: flex; align-items: center; gap: 8px;">
                              <input type="checkbox" id="bulkCreateMissing" /> Create missing unit-item policies
                          </label>
                          <p class="muted" style="margin: 0;">Creating missing policies requires a positive rate and whole unit free quantity. Existing policies change only the selected fields. Annual quantities and Actual Prices remain unchanged.</p>
                          <div style="border: 1px solid var(--line); border-radius: 6px; padding: 12px; background: #111821;">
                              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
                                  <strong style="color: var(--muted);">Units <span id="bulkSelectedUnitCount" role="status"></span></strong>
                                  <div style="display: flex; gap: 8px;">
                                      <button type="button" class="secondary" id="bulkUpdateSelectAllBtn" style="padding: 4px 8px; font-size: 12px;">Select All Matching</button>
                                      <button type="button" class="secondary" id="bulkUpdateClearBtn" style="padding: 4px 8px; font-size: 12px;">Clear Matching</button>
                                  </div>
                              </div>
                              <input type="text" id="bulkUpdateUnitSearch" placeholder="Search Units..." style="width: 100%; margin-bottom: 10px;" autocomplete="off" />
                              <div id="bulkUpdateUnitList" style="max-height: 200px; overflow-y: auto; display: grid; gap: 6px; border: 1px solid var(--line); padding: 8px; border-radius: 4px; background: var(--bg);">
                                  <!-- Units injected here -->
                              </div>
                          </div>
                      </form>
          </div>
          <footer class="modal-footer">
            <button type="button" class="secondary" id="cancelBulkUpdateBtn">Close</button>
            <button type="submit" form="bulkUpdateForm" class="primary">Apply Update</button>
          </footer>
        </section>
      </div>

      <!-- Bulk Update Modals -->
      <div class="modal-backdrop" id="bulkUpdateConfirmModal">
          <div class="modal" role="dialog" aria-modal="true" aria-labelledby="bulkConfirmTitle" style="width: 440px; margin: auto;">
              <div class="modal-header">
                  <h3 id="bulkConfirmTitle">Confirm Bulk Update</h3>
              </div>
              <div class="modal-body" style="padding: 18px; line-height: 1.6;">
                  <div style="display: grid; grid-template-columns: 1fr; gap: 8px; margin-bottom: 16px;">
                      <div><span style="color: var(--muted);">Item: </span><strong id="bulkConfirmItem"></strong></div>
                      <div><span style="color: var(--muted);">Updates: </span><strong id="bulkConfirmUpdates"></strong></div>
                      <div><span style="color: var(--muted);">Units Selected: </span><strong id="bulkConfirmUnits"></strong></div>
                  </div>
                  <p id="bulkConfirmMessage" style="margin: 0; color: var(--muted);"></p>
              </div>
              <div class="modal-footer">
                  <button type="button" class="secondary" id="bulkConfirmCancelBtn">Cancel</button>
                  <button type="button" class="primary" id="bulkConfirmUpdateBtn">Update</button>
              </div>
          </div>
      </div>

      <div class="modal-backdrop" id="bulkUpdateResultModal">
          <div class="modal" role="dialog" aria-modal="true" aria-labelledby="bulkResultTitle" style="width: 500px; margin: auto;">
              <div class="modal-header">
                  <h3 id="bulkResultTitle">Bulk Policy Results</h3>
              </div>
              <div class="modal-body" style="padding: 18px; line-height: 1.6;">
                  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(76px, 1fr)); gap: 8px; padding-bottom: 14px; border-bottom: 1px solid var(--line); margin-bottom: 14px;">
                      <div><span style="color: var(--muted); display: block;">Created</span><strong class="text-green" id="bulkResultCreated" style="font-size: 20px;"></strong></div>
                      <div><span style="color: var(--muted); display: block;">Unchanged</span><strong id="bulkResultUnchanged" style="font-size: 20px;"></strong></div>
                      <div><span style="color: var(--muted); display: block;">Updated</span><strong class="text-green" id="bulkResultUpdated" style="font-size: 20px;"></strong></div>
                      <div><span style="color: var(--muted); display: block;">Skipped</span><strong class="text-amber" id="bulkResultSkipped" style="font-size: 20px;"></strong></div>
                      <div><span style="color: var(--muted); display: block;">Failed</span><strong class="text-red" id="bulkResultFailed" style="font-size: 20px;"></strong></div>
                  </div>
                  <strong style="color: var(--muted); display: block; margin-bottom: 8px;">Skipped / Failed Units:</strong>
                  <div id="bulkResultSkippedList" style="max-height: 160px; overflow-y: auto; font-size: 13px; color: var(--muted); background: #111821; padding: 10px; border-radius: 6px; border: 1px solid var(--line);"></div>
                  <p id="bulkResultReviewStatus" style="margin: 12px 0 0; color: var(--muted);"></p>
              </div>
              <div class="modal-footer">
                  <button type="button" class="primary" id="bulkResultCloseBtn">Close</button>
              </div>
          </div>
      </div>
  `;
  policiesView.insertAdjacentHTML('beforeend', toolsHtml);

  const bulkModal = document.getElementById('managementToolsPanel');
  const closeBulkUpdate = () => {
    if (bulkPolicySaving || document.getElementById('bulkUpdateConfirmModal').classList.contains('show')) return;
    bulkModal.classList.remove('show');
    bulkModal.setAttribute('aria-hidden', 'true');
    document.getElementById('openBulkUpdateBtn')?.focus();
  };
  document.getElementById('openBulkUpdateBtn')?.addEventListener('click', () => {
    renderManagementToolsSection();
    bulkModal.classList.add('show');
    bulkModal.setAttribute('aria-hidden', 'false');
    document.getElementById('bulkUpdateItemSelect')?.focus();
  });
  document.getElementById('closeBulkUpdateBtn')?.addEventListener('click', closeBulkUpdate);
  document.getElementById('cancelBulkUpdateBtn')?.addEventListener('click', closeBulkUpdate);
  // Keep keyboard focus inside the top visible bulk dialog, including confirmation.
  document.addEventListener('keydown', event => {
    const activeModal = ['bulkUpdateResultModal', 'bulkUpdateConfirmModal', 'managementToolsPanel']
      .map(id => document.getElementById(id)).find(modal => modal?.classList.contains('show'));
    if (!activeModal || !document.getElementById('policies')?.classList.contains('active')) return;
    if (event.key === 'Escape' && activeModal === bulkModal) {
      event.preventDefault();
      closeBulkUpdate();
    }
    if (event.key !== 'Tab') return;
    const focusable = [...activeModal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled])')]
      .filter(element => element.getClientRects().length);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!activeModal.contains(document.activeElement) || (event.shiftKey && document.activeElement === first) ||
        (!event.shiftKey && document.activeElement === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });

  function syncBulkRequirements() {
    const create = document.getElementById("bulkCreateMissing").checked;
    document.getElementById("bulkUpdatePrice").required = create || document.getElementById("chkUpdatePrice").checked;
    document.getElementById("bulkUpdateQty").required = create || document.getElementById("chkUpdateQty").checked;
  }
  document.getElementById("chkUpdatePrice")?.addEventListener("change", syncBulkRequirements);
  document.getElementById("chkUpdateQty")?.addEventListener("change", syncBulkRequirements);
  document.getElementById("bulkCreateMissing")?.addEventListener("change", (event) => {
    if (event.target.checked) document.getElementById("chkUpdatePrice").checked = true;
    syncBulkRequirements();
  });

  document.getElementById("bulkUpdateUnitSearch")?.addEventListener("input", renderBulkUpdateUnits);

  document.getElementById("bulkUpdateUnitList")?.addEventListener("change", (e) => {
    if (e.target.classList.contains("bulk-unit-cb")) {
      if (e.target.checked) window.ManagementToolsContext.selectedUnits.add(e.target.value);
      else window.ManagementToolsContext.selectedUnits.delete(e.target.value);
      updateBulkSelectedUnitCount();
    }
  });

  document.getElementById("bulkUpdateSelectAllBtn")?.addEventListener("click", () => {
    const search = (document.getElementById("bulkUpdateUnitSearch")?.value || "").toLowerCase();
    document.querySelectorAll(".bulk-unit-cb").forEach(cb => {
      if(cb.value.toLowerCase().includes(search)) {
        cb.checked = true;
        window.ManagementToolsContext.selectedUnits.add(cb.value);
      }
    });
    updateBulkSelectedUnitCount();
  });

  document.getElementById("bulkUpdateClearBtn")?.addEventListener("click", () => {
    const search = (document.getElementById("bulkUpdateUnitSearch")?.value || "").toLowerCase();
    document.querySelectorAll(".bulk-unit-cb").forEach(cb => {
       if(cb.value.toLowerCase().includes(search)) {
          cb.checked = false;
          window.ManagementToolsContext.selectedUnits.delete(cb.value);
       }
    });
    updateBulkSelectedUnitCount();
  });

  let confirmedBulkPayload = null;
  let bulkPolicySaving = false;
  document.getElementById("bulkUpdateForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (bulkPolicySaving) return;
    const item = document.getElementById("bulkUpdateItemSelect").value;
    const priceStr = document.getElementById("bulkUpdatePrice").value;
    const qtyStr = document.getElementById("bulkUpdateQty").value;
    
    const updatePrice = document.getElementById("chkUpdatePrice").checked;
    const updateQty = document.getElementById("chkUpdateQty").checked;

    const createMissing = document.getElementById("bulkCreateMissing").checked;
    if (!item) return toast("Select an item.");
    if (createMissing && (!updatePrice || !(Number(priceStr) > 0) || qtyStr.trim() === '' || !Number.isSafeInteger(Number(qtyStr)) || Number(qtyStr) < 0)) return toast("To create missing policies, select Update Deduction Rate, enter a positive rate and a whole allowed quantity.");
    if (!updatePrice && !updateQty) return toast("Select at least one update option.");
    if (window.ManagementToolsContext.selectedUnits.size === 0) return toast("Select at least one unit.");

    confirmedBulkPayload = {
      item_name: item, update_price: updatePrice, new_price: updatePrice ? priceStr : undefined,
      update_qty: updateQty, create_missing: createMissing,
      new_qty: updateQty || createMissing ? qtyStr : undefined,
      units: Array.from(window.ManagementToolsContext.selectedUnits),
    };
    document.getElementById("bulkConfirmItem").textContent = item;
    
    let updatesTxt = [];
    if (updatePrice) updatesTxt.push(`Deduction Rate -> ₹${priceStr}`);
    if (updateQty) updatesTxt.push(`Allowed Qty -> ${qtyStr}`);
    document.getElementById("bulkConfirmUpdates").textContent = updatesTxt.join(" | ");
    
    document.getElementById("bulkConfirmUnits").textContent = window.ManagementToolsContext.selectedUnits.size;
    document.getElementById("bulkConfirmMessage").textContent = createMissing
      ? `Missing policies will be created for the selected units with rate ₹${priceStr} and unit allowed quantity ${qtyStr}. Existing policies will only change the checked fields. Annual limits, Actual Prices and approved payroll are not changed.`
      : "Only existing policies will be updated. Missing policies will be skipped. To create them, cancel and tick Create missing unit-item policies. Annual limits, Actual Prices and unselected settings remain unchanged.";

    document.getElementById("bulkUpdateConfirmModal").classList.add("show");
    document.getElementById("bulkConfirmCancelBtn")?.focus();
  });

  document.getElementById("bulkConfirmCancelBtn")?.addEventListener("click", () => {
    confirmedBulkPayload = null;
    document.getElementById("bulkUpdateConfirmModal").classList.remove("show");
    document.querySelector('[form="bulkUpdateForm"]')?.focus();
  });

  document.getElementById("bulkConfirmUpdateBtn")?.addEventListener("click", async () => {
    if (bulkPolicySaving || !confirmedBulkPayload) return;
    const payload = confirmedBulkPayload;
    confirmedBulkPayload = null;
    bulkPolicySaving = true;
    document.getElementById("bulkUpdateConfirmModal").classList.remove("show");
    try {
      startProgress();
      const result = await window.uniformManager.bulkUpdatePolicy(payload);
      state = result.state;
      if (result.recalculated) await refreshReviewQueueAfterPolicyChange();
      stopProgress();

      document.getElementById("bulkResultCreated").textContent = result.created || 0;
      document.getElementById("bulkResultUnchanged").textContent = result.unchanged || 0;
      document.getElementById("bulkResultUpdated").textContent = result.updated;
      document.getElementById("bulkResultSkipped").textContent = result.skipped;
      document.getElementById("bulkResultFailed").textContent = result.failed;
      document.getElementById("bulkResultReviewStatus").textContent = result.recalculated
        ? `Review Queue recalculated successfully (${result.generated} new pending review group(s)).`
        : "No review-affecting policy rows changed; recalculation was not needed.";
      
      const skippedHtml = result.skippedDetails.map(d => `<div style="margin-bottom: 4px;"><strong>${escapeHtml(d.unit)}</strong>: ${escapeHtml(d.reason)}${d.reason === "Item not configured in policy." ? " Select Create missing unit-item policies in Bulk Item Update, or configure this unit individually." : ""}</div>`).join('') || `<div>None</div>`;
      document.getElementById("bulkResultSkippedList").innerHTML = skippedHtml;

      bulkModal.classList.remove("show");
      bulkModal.setAttribute("aria-hidden", "true");
      document.getElementById("bulkUpdateResultModal").classList.add("show");
      document.getElementById("bulkResultCloseBtn")?.focus();

      document.getElementById("bulkUpdateForm").reset();
      syncBulkRequirements();
      window.ManagementToolsContext.selectedUnits.clear();
      renderManagementToolsSection();
      renderPolicies();

    } catch (error) {
      stopProgress();
      await refreshEntitlementsStateAfterFailure();
      showImportError(`Bulk policy save or refresh could not be confirmed. Check saved policies before retrying. ${error.message || ''}`);
    } finally {
      bulkPolicySaving = false;
    }
  });

  document.getElementById("bulkResultCloseBtn")?.addEventListener("click", () => {
    document.getElementById("bulkUpdateResultModal").classList.remove("show");
    document.getElementById("openBulkUpdateBtn")?.focus();
  });

  window.ManagementToolsContext.initialized = true;
}

function renderManagementToolsSection() {
  initManagementToolsUI();

  // Aggregate items seamlessly from the master inventory and active policies
  const itemsSet = new Set();
  (state.items || []).forEach(i => { if (i.item_name) itemsSet.add(String(i.item_name).trim()); });
  (state.policies || []).forEach(p => { if (p.item_name) itemsSet.add(String(p.item_name).trim()); });
  if (state.uniformIssueMatrix && Array.isArray(state.uniformIssueMatrix.items)) {
      state.uniformIssueMatrix.items.forEach(i => { if (i) itemsSet.add(String(i).trim()); });
  }

  const sortedItems = Array.from(itemsSet).filter(Boolean).sort((a,b) => a.localeCompare(b));

  const itemSelect = document.getElementById("bulkUpdateItemSelect");
  if (itemSelect) {
    const currentItem = itemSelect.value;
    itemSelect.innerHTML = `<option value="">Select Item...</option>` +
      sortedItems.map(item => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`).join("");
    itemSelect.value = currentItem;
  }

  const units = new Set();
  (state.employees || []).forEach(e => { if (e.unit) units.add(String(e.unit).trim()); });
  (state.policies || []).forEach(p => { if (p.unit) units.add(String(p.unit).trim()); });
  if (state.uniformIssueMatrix && Array.isArray(state.uniformIssueMatrix.rows)) {
    state.uniformIssueMatrix.rows.forEach(r => { if (r.unit) units.add(String(r.unit).trim()); });
  }
  window.ManagementToolsContext.allUnits = [...units].filter(Boolean).sort();
  
  for (const selected of window.ManagementToolsContext.selectedUnits) {
      if (!units.has(selected)) window.ManagementToolsContext.selectedUnits.delete(selected);
  }

  renderBulkUpdateUnits();
}

function updateBulkSelectedUnitCount() {
  const count = document.getElementById("bulkSelectedUnitCount");
  if (count) count.textContent = `(${window.ManagementToolsContext.selectedUnits.size} selected)`;
}

function renderBulkUpdateUnits() {
  const container = document.getElementById("bulkUpdateUnitList");
  const search = (document.getElementById("bulkUpdateUnitSearch")?.value || "").toLowerCase();

  if (!container) return;
  updateBulkSelectedUnitCount();

  container.innerHTML = window.ManagementToolsContext.allUnits.filter(u => u.toLowerCase().includes(search)).map(unit => `
    <label style="display: flex; align-items: center; gap: 8px; padding: 4px; cursor: pointer; border-radius: 4px;" class="unit-checkbox-label">
      <input type="checkbox" value="${escapeHtml(unit)}" class="bulk-unit-cb" style="margin-top: 2px;" ${window.ManagementToolsContext.selectedUnits.has(unit) ? 'checked' : ''} />
      <span>${escapeHtml(unit)}</span>
    </label>
  `).join("") || `<div class="empty" style="padding: 4px;">No units found.</div>`;
}
