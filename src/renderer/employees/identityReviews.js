function identityReviewEscape(value) {
  return typeof escapeHtml === 'function' ? escapeHtml(value ?? '') : String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

let identityReviewCases = [];

function identityReviewDate(issue) {
  return issue.issue_period_label || [issue.issue_month, issue.issue_year].filter(Boolean).join('/') || issue.issued_at || 'Date not recorded';
}

function identityIssueKey(issue) {
  return [identityReviewDate(issue), String(issue.item_name || '').trim().toLowerCase(), Number(issue.quantity || 0)].join('|');
}

function identityCompareSummary(candidate, incomingIssues, incomingEmployee) {
  const fields = [
    ['Name', candidate.employee_name, incomingEmployee.employee_name],
    ["Father's name", candidate.father_name, incomingEmployee.father_name],
    ['Mobile', candidate.mobile_number, incomingEmployee.mobile_number],
    ['Designation', candidate.designation, incomingEmployee.designation],
  ];
  const normalized = (value) => String(value || '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const fieldRows = fields.map(([label, oldValue, newValue]) => {
    const oldText = String(oldValue || '').trim();
    const newText = String(newValue || '').trim();
    const same = oldText && newText && normalized(oldText) === normalized(newText);
    const conflict = oldText && newText && !same;
    return `<li><b>${identityReviewEscape(label)}:</b> ${identityReviewEscape(oldText || 'Missing')} ↔ ${identityReviewEscape(newText || 'Missing')} <span class="muted">${same ? 'Match' : conflict ? 'Difference' : 'Insufficient data'}</span></li>`;
  }).join('');
  const oldIssues = candidate.distribution_history || [];
  const oldKeys = new Set(oldIssues.map(identityIssueKey));
  const overlaps = incomingIssues.filter((issue) => oldKeys.has(identityIssueKey(issue)));
  const oldItems = new Set(oldIssues.map((issue) => String(issue.item_name || '').trim().toLowerCase()));
  const sharedItems = [...new Set(incomingIssues.map((issue) => String(issue.item_name || '').trim().toLowerCase()).filter((item) => item && oldItems.has(item)))];
  const oldUnits = new Set((candidate.unit_history || []).map((row) => String(row.unit || '').trim().toLowerCase()).filter(Boolean));
  const newUnits = new Set(incomingIssues.map((issue) => String(issue.unit || '').trim().toLowerCase()).filter(Boolean));
  const conflictingUnits = [...newUnits].filter((unit) => oldUnits.size && !oldUnits.has(unit));
  return `<section class="panel flush" style="padding:14px;"><h4 style="margin:0 0 8px;">Comparison summary</h4>
    <ul style="margin:0;padding-left:20px;display:grid;gap:5px;">${fieldRows}
      <li><b>Employee code:</b> ${identityReviewEscape(candidate.employee_code)} ↔ ${identityReviewEscape(incomingEmployee.employee_code || 'Missing')} <span class="muted">${candidate.employee_code === incomingEmployee.employee_code ? 'Same code' : 'Different codes'}</span></li>
      <li><b>Unit / company:</b> ${conflictingUnits.length ? `Incoming unit differs from recorded unit history (${identityReviewEscape([...conflictingUnits].join(', '))}); a transfer does not establish a different identity.` : 'No conflicting unit history found.'}</li>
      <li><b>Distribution dates:</b> ${overlaps.length ? `${overlaps.length} exact period/item/quantity overlap(s) found; compare as evidence only.` : 'No exact period/item/quantity overlap found.'}</li>
      <li><b>Shared items:</b> ${sharedItems.length ? identityReviewEscape(sharedItems.join(', ')) : 'No shared item names recorded.'}</li>
      <li><b>Evidence gaps:</b> ${fields.filter(([, a, b]) => !String(a || '').trim() || !String(b || '').trim()).map(([label]) => label).join(', ') || 'No missing identity fields in the fields shown.'}</li>
    </ul><p class="muted" style="margin:8px 0 0;">Similar distribution patterns are supporting evidence only and do not prove identity.</p></section>`;
}

function renderIdentityIssues(issues, emptyText) {
  return `<div class="table-wrap" style="max-height:330px;"><table><thead><tr><th>Date / Period</th><th>Unit</th><th>Item</th><th>Qty</th><th>Current item price</th><th>Current amount</th><th>Source</th></tr></thead><tbody>
    ${issues.map((row) => `<tr><td>${identityReviewEscape(identityReviewDate(row))}</td><td>${identityReviewEscape(row.unit || '—')}</td><td>${identityReviewEscape(row.item_name)}</td><td>${Number(row.quantity || 0)}</td><td>${Number(row.actual_price || 0).toFixed(2)}</td><td>${Number(row.current_amount || 0).toFixed(2)}</td><td>${identityReviewEscape(row.import_source?.file_name || row.import_source?.file_path || row.source_sheet || '—')}${row.import_source?.selected_sheet ? ` / ${identityReviewEscape(row.import_source.selected_sheet)}` : ''}${row.source_row ? ` · row ${Number(row.source_row)}` : ''}</td></tr>`).join('') || `<tr><td colspan="7" class="empty">${identityReviewEscape(emptyText)}</td></tr>`}
    </tbody></table></div>`;
}

function renderExistingEmployee(candidate) {
  const generated = Boolean(String(candidate.imported_employee_code || '').trim());
  const history = candidate.distribution_history || [];
  const unitHistory = candidate.unit_history || [];
  const distributionNameHistory = candidate.distribution_name_history || [];
  return `<article class="panel identity-record"><h4 style="margin:0;">Existing employee</h4>
    <div class="identity-field-grid">
      <span>Code: <b>${identityReviewEscape(candidate.employee_code)}</b> <span class="badge">${generated ? 'Application generated' : 'Existing code'}</span></span>
      <span>Name: <b>${identityReviewEscape(candidate.employee_name)}</b></span><span>Father: <b>${identityReviewEscape(candidate.father_name || 'Not provided')}</b></span>
      <span>Unit/company: <b>${identityReviewEscape(candidate.unit || 'Not provided')}</b></span><span>Mobile: <b>${identityReviewEscape(candidate.mobile_number || 'Not provided')}</b></span>
      <span>Designation: <b>${identityReviewEscape(candidate.designation || 'Not provided')}</b></span><span>Godown: <b>${identityReviewEscape(candidate.godown || 'Not provided')}</b></span><span>Record status: <b>${identityReviewEscape(candidate.status || 'Unknown')}</b></span>
    </div>
    <details class="identity-evidence"><summary>Names in distribution history</summary><ul>${distributionNameHistory.map((entry) => `<li>${identityReviewEscape(entry.employee_name)} · ${Number(entry.record_count || 0)} distribution record(s)</li>`).join('') || '<li>No distribution name history recorded.</li>'}</ul></details>
    <details class="identity-evidence"><summary>Recorded unit history</summary><ul>${unitHistory.map((unit) => `<li>${identityReviewEscape(unit.unit)} · ${identityReviewEscape(unit.first_seen || 'date not recorded')} to ${identityReviewEscape(unit.last_seen || 'date not recorded')} · ${Number(unit.distribution_rows || 0)} distribution rows</li>`).join('') || '<li>No unit history recorded.</li>'}</ul></details>
    <details class="identity-evidence"><summary>Historical uniform distributions (${history.length})</summary>${renderIdentityIssues(history, 'No distribution history recorded.')}</details>
  </article>`;
}

function renderIncomingEmployee(review) {
  const incoming = review.incoming?.incoming_employee || {};
  const sources = review.importSources || [];
  return `<article class="panel identity-record"><h4 style="margin:0;">${review.isExistingPair ? "Other saved employee" : "Incoming employee"}</h4>
    <div class="identity-field-grid">
      <span>Proposed code: <b>${identityReviewEscape(incoming.employee_code || 'Not provided')}</b></span><span>Name: <b>${identityReviewEscape(incoming.employee_name)}</b></span>
      <span>Father: <b>${identityReviewEscape(incoming.father_name || 'Not provided')}</b></span><span>Unit/company: <b>${identityReviewEscape(incoming.unit || 'Not provided')}</b></span>
      <span>Mobile: <b>${identityReviewEscape(incoming.mobile_number || 'Not provided')}</b></span><span>Designation: <b>${identityReviewEscape(incoming.designation || 'Not provided')}</b></span>
      <span>Godown: <b>${identityReviewEscape(incoming.godown || 'Not provided')}</b></span>
    </div>
    <details class="identity-evidence"><summary>Import source</summary><ul>${sources.map((source) => `<li>${identityReviewEscape(source.file_name || source.file_path || 'Workbook not recorded')} · sheet ${identityReviewEscape(source.selected_sheet || source.sheet_name || 'not recorded')} · imported ${identityReviewEscape(source.imported_at || 'date not recorded')} · batch ${identityReviewEscape(source.id || 'not recorded')}</li>`).join('') || '<li>Import source metadata unavailable.</li>'}</ul></details>
    <details class="identity-evidence"><summary>Incoming distributions (${(review.incoming?.incoming_issues || []).length})</summary>${renderIdentityIssues(review.incoming?.incoming_issues || [], 'No distribution rows recorded.')}</details>
  </article>`;
}

function renderIdentityReviewCase(review) {
  const status = review.status || 'Pending';
  const caseKey = identityReviewEscape(String(review.id));
  const existingPair = Boolean(review.isExistingPair);
  const readOnlyConflict = Boolean(review.isHistoricalConflict || review.isAmbiguousCode);
  const pairOptions = existingPair ? [review.candidates[0], review.incoming?.incoming_employee].filter(Boolean).map(e => `<option value="${Number(e.id)}">${identityReviewEscape(e.employee_code)}</option>`).join('') : '';
  const candidateOptions = review.candidates.map((candidate) => `<option value="${Number(candidate.id)}">${identityReviewEscape(candidate.employee_code)} — ${identityReviewEscape(candidate.employee_name)}${candidate.father_name ? ` · Father: ${identityReviewEscape(candidate.father_name)}` : ''}</option>`).join('');
  const firstCandidate = review.candidates[0];
  const comparison = firstCandidate ? identityCompareSummary(firstCandidate, review.incoming?.incoming_issues || [], review.incoming?.incoming_employee || {}) : '';
  const ownerName = identityReviewEscape(review.conflictingEmployee?.employee_name || 'another employee record');
  const incomingCode = identityReviewEscape(review.incoming?.incoming_employee?.employee_code || 'Unknown');
  const codeConflict = review.sameCodeIdentityConflict
    ? `<div class="identity-conflict"><strong>Identity conflict</strong><span>Code <b>${incomingCode}</b> belongs to ${ownerName}. Confirm the identity, or enter an unused code for a different employee.</span></div>`
    : review.codeConflict ? `<div class="identity-conflict"><strong>Code already in use</strong><span><b>${incomingCode}</b> is assigned to ${identityReviewEscape(review.conflictingEmployee?.employee_code || '')} — ${ownerName}. Linking is blocked. Use an unused code to create a separate employee.</span></div>` : '';
  const distinctCodeField = review.codeOwnerConflict ? `<label class="identity-new-code">New employee code (for a different employee)<input type="text" data-identity-new-code="${caseKey}" autocomplete="off" placeholder="Enter unused employee code" /></label>` : '';
  const reason = identityReviewEscape(review.reason || 'Possible identity match');
  return `<article class="panel identity-review-case" data-identity-case="${caseKey}" data-status="${identityReviewEscape(status)}">
    <div class="identity-case-heading"><h3>${review.isAmbiguousCode ? 'Ambiguous saved employee code' : review.isHistoricalConflict ? 'Historical identity conflict' : existingPair ? 'Possible duplicate saved employees' : `Identity review #${caseKey}`}</h3><span class="badge ${status === 'Pending' ? 'Pending' : 'Completed'}">${identityReviewEscape(status)}${review.resolution ? ` · ${identityReviewEscape(review.resolution)}` : ''}</span></div>
    ${codeConflict}
    ${codeConflict ? `<details class="identity-evidence"><summary>Why flagged</summary><p>${reason}</p></details>` : `<p class="identity-reason"><b>Reason flagged:</b> ${reason}</p>`}
    ${review.isHistoricalConflict ? `<p class="identity-reason"><b>Historical evidence:</b> ${identityReviewEscape(review.conflictingHistoricalName)} · ${Number(review.historicalRecordCount || 0)} distribution row(s) · periods ${identityReviewEscape(review.historicalPeriods || 'not recorded')} · units ${identityReviewEscape(review.historicalUnits || 'not recorded')}</p>` : ''}
    ${review.candidates.length > 1 ? `<label class="identity-candidate-select">Possible existing employees (${review.candidates.length}) — review each candidate<select data-identity-candidate="${caseKey}">${candidateOptions}</select></label>` : ''}
    <div class="identity-record-grid">
      <div data-candidate-panels="${caseKey}">${review.candidates.map((candidate, index) => `<div data-candidate-panel="${caseKey}" data-candidate-id="${Number(candidate.id)}"${index ? ' style="display:none"' : ''}>${renderExistingEmployee(candidate)}</div>`).join('') || '<article class="panel identity-record"><h4>Existing employee</h4><p class="muted">Existing candidate details are no longer available.</p></article>'}</div>
      ${renderIncomingEmployee(review)}
    </div>
    ${firstCandidate ? `<details class="identity-evidence"><summary>Comparison details</summary><div data-comparison="${caseKey}">${comparison}</div></details>` : ''}
    ${status === 'Pending' ? readOnlyConflict ? '<p class="muted">Original source records must be verified before reassigning this historical data. Nothing has been changed automatically.</p>' : `<div class="identity-resolution">
      ${review.isHistoricalConflict ? '<p class="muted">Historical records stay unchanged. Use the record-level review workflow for any correction. A separate identity requires a distinct employee code.</p>' : ''}
      ${distinctCodeField}
      ${existingPair ? `<label class="identity-candidate-select">Employee code to keep if the same person<select data-existing-pair-target="${caseKey}">${pairOptions}</select></label><p class="muted">All saved distributions and decisions will be retained under the selected code. No quantities are automatically removed.</p>` : ''}
      <div class="identity-resolution-actions">
        ${review.isHistoricalConflict ? '' : `<button class="primary" type="button" data-identity-resolve="Same Employee" data-identity-review="${caseKey}" ${!review.candidates.length || review.codeConflict ? 'disabled' : ''}>${existingPair ? "Same Employee — Consolidate" : "Same Employee — Link / Correct"}</button>`}
        ${review.isHistoricalConflict ? "" : `<button class="secondary" type="button" data-identity-resolve="Different Employees" data-identity-review="${caseKey}">${existingPair ? "Different Employees — Keep Separate" : "Different Employee — Create Entry"}</button>`}
      </div>
      <p class="muted">${existingPair ? "Review later: saved records remain unchanged." : "Review later: leave this case pending; incoming distributions remain staged."}</p>
    </div>` : `<p class="muted">Resolved ${identityReviewEscape(review.resolved_at || '')}${review.resolvedEmployee ? ` · incoming identity code ${identityReviewEscape(review.resolvedEmployee.employee_code)}` : ''}</p>`}
  </article>`;
}

function filterAndRenderIdentityCases() {
  const container = document.getElementById('employeeIdentityReviewRows');
  if (!container) return;
  const query = String(document.getElementById('identityReviewSearch')?.value || '').trim().toLowerCase();
  const status = document.getElementById('identityReviewStatus')?.value || 'All';
  const sort = document.getElementById('identityReviewSort')?.value || 'newest';
  const rows = identityReviewCases.filter((review) => {
    if (status !== 'All' && review.status !== status) return false;
    const incoming = review.incoming?.incoming_employee || {};
    const haystack = [review.reason, review.status, incoming.employee_code, incoming.employee_name, incoming.father_name, incoming.unit, ...(review.candidates || []).flatMap((candidate) => [candidate.employee_code, candidate.employee_name, candidate.father_name, candidate.unit])].join(' ').toLowerCase();
    return !query || haystack.includes(query);
  });
  rows.sort((a, b) => sort === 'oldest' ? Number(a.id) - Number(b.id) : sort === 'name' ? String(a.incoming?.incoming_employee?.employee_name || '').localeCompare(String(b.incoming?.incoming_employee?.employee_name || '')) : Number(b.id) - Number(a.id));
  const pending = identityReviewCases.filter((review) => review.status === 'Pending').length;
  const count = document.getElementById('identityReviewPendingCount');
  if (count) count.textContent = String(pending);
  container.innerHTML = rows.length ? rows.map(renderIdentityReviewCase).join('') : '<div class="empty">No duplicate employee cases match these filters.</div>';
}

window.loadEmployeeIdentityReviews = async function() {
  const container = document.getElementById('employeeIdentityReviewRows');
  if (!container || !window.uniformManager?.getEmployeeIdentityReviews) return;
  try {
    identityReviewCases = await window.uniformManager.getEmployeeIdentityReviews();
    filterAndRenderIdentityCases();
  } catch (error) {
    container.innerHTML = `<div class="empty">Unable to load duplicate employee cases: ${identityReviewEscape(error.message || error)}</div>`;
  }
};

document.addEventListener('input', (event) => { if (event.target.id === 'identityReviewSearch') filterAndRenderIdentityCases(); });
document.addEventListener('change', (event) => {
  if (['identityReviewStatus', 'identityReviewSort'].includes(event.target.id)) filterAndRenderIdentityCases();
  if (event.target.matches('[data-identity-candidate]')) {
    const reviewId = event.target.dataset.identityCandidate;
    const review = identityReviewCases.find((row) => String(row.id) === String(reviewId));
    const candidateId = Number(event.target.value);
    document.querySelectorAll(`[data-candidate-panel="${reviewId}"]`).forEach((panel) => { panel.style.display = Number(panel.dataset.candidateId) === candidateId ? '' : 'none'; });
    const candidate = review?.candidates.find((row) => Number(row.id) === candidateId);
    const summary = document.querySelector(`[data-comparison="${reviewId}"]`);
    if (candidate && summary) summary.innerHTML = identityCompareSummary(candidate, review.incoming?.incoming_issues || [], review.incoming?.incoming_employee || {});
  }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-identity-resolve]');
  if (!button) return;
  const rawReviewId = button.dataset.identityReview;
  const reviewId = /^\d+$/.test(rawReviewId) ? Number(rawReviewId) : rawReviewId;
  const resolution = button.dataset.identityResolve;
  const candidateSelect = document.querySelector(`[data-identity-candidate="${reviewId}"]`);
  const pairSelect = String(reviewId).startsWith("existing-pair:") ? document.querySelector(`[data-existing-pair-target="${reviewId}"]`) : null;
  const employeeId = pairSelect ? Number(pairSelect.value) : candidateSelect ? Number(candidateSelect.value) : undefined;
  const review = identityReviewCases.find((row) => String(row.id) === String(reviewId));
  const newEmployeeCode = document.querySelector(`[data-identity-new-code="${reviewId}"]`)?.value?.trim() || '';
  if (resolution === 'Different Employees' && review?.codeOwnerConflict && !newEmployeeCode) {
    showImportError('Enter a distinct employee code before resolving this code conflict as a different employee.');
    return;
  }
  if (review?.isExistingPair && resolution === "Same Employee" && !confirm("Consolidate these two saved identities? All distributions and review decisions will be retained under the selected code.")) return;
  button.disabled = true;
  try {
    const result = await window.uniformManager.resolveEmployeeIdentityReview({ reviewId, resolution, employeeId, newEmployeeCode });
    if (result.state) state = result.state;
    await window.loadEmployeeIdentityReviews();
    if (typeof render === 'function') render();
    toast(resolution === 'Same Employee' ? `Codes linked. Existing history remains under ${result.employeeCode}.` : review?.isExistingPair ? 'Employees kept separate.' : `Separate employee identity created as ${result.employeeCode}.`);
  } catch (error) {
    button.disabled = false;
    showImportError(error.message || 'Duplicate employee case could not be resolved.');
  }
});
