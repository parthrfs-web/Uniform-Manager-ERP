function setImporting(isImporting) {
  const button = document.getElementById("goImportBtn");
  if(button) {
    button.disabled = isImporting;
    button.textContent = isImporting ? "Importing..." : "Choose Excel Workbook";
    button.classList.toggle("is-loading", isImporting);
    button.setAttribute("aria-busy", String(isImporting));
  }
}

function showImportModal(inspection) {
  pendingInspection = inspection;
  selectedSheetName = inspection.candidates.find((candidate) => candidate.canImport)?.sheetName || null;
  document.getElementById("importModalSubtitle").textContent =
    `${inspection.fileName} - review all sheets before importing.`;
  renderSheetCandidates();
  document.getElementById("importModal").classList.add("show");
}

function hideImportModal() {
  document.getElementById("importModal").classList.remove("show");
}

function renderDetectedColumns(columns = {}) {
  const fieldLabels = {
    employee_code: "Employee Code",
    employee_name: "Employee Name",
    father_name: "Father's Name",
    unit: "Unit / Company",
    godown: "Godown",
    mobile_number: "Mobile Number",
    designation: "Designation",
  };
  const detected = Object.entries(fieldLabels)
    .filter(([key]) => columns[key])
    .map(([key, label]) => `<span class="sheet-field-chip"><b>${label}</b><span>${escapeHtml(columns[key])}</span></span>`);
  return detected.length ? detected.join("") : `<span class="sheet-empty-note">No employee fields detected</span>`;
}

function renderSampleRows(rows = []) {
  const fields = [
    ["employee_code", "Employee Code"],
    ["employee_name", "Employee Name"],
    ["father_name", "Father's Name"],
    ["unit", "Unit / Company"],
    ["godown", "Godown"],
  ];
  const visibleFields = fields.filter(([key]) => rows.some((row) => row?.[key] !== undefined && row?.[key] !== null && row[key] !== ""));
  if (!rows.length || !visibleFields.length) return `<p class="sheet-empty-note">No employee sample rows detected for this worksheet.</p>`;
  return `<div class="sheet-sample-wrap"><table class="sheet-sample-table"><thead><tr>${visibleFields.map(([, label]) => `<th>${label}</th>`).join("")}</tr></thead><tbody>${rows.slice(0, 5).map((row) => `<tr>${visibleFields.map(([key]) => `<td>${escapeHtml(row?.[key] ?? "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function renderSheetCandidates() {
  const list = document.getElementById("sheetCandidates");
  const confirm = document.getElementById("confirmImportBtn");
  confirm.disabled = !selectedSheetName;
  const candidates = Array.isArray(pendingInspection?.candidates) ? pendingInspection.candidates : [];
  list.innerHTML = candidates.map((candidate, index) => {
    const checked = candidate.sheetName === selectedSheetName ? "checked" : "";
    const disabled = candidate.canImport ? "" : "disabled";
    const classes = [
      "candidate",
      candidate.sheetName === selectedSheetName ? "selected" : "",
      candidate.canImport ? "" : "disabled",
    ].filter(Boolean).join(" ");
    const reasons = Array.isArray(candidate.reasons) ? candidate.reasons : [];
    const warnings = reasons.filter((reason) => /^(WARNING|ERROR):/i.test(reason));
    const status = candidate.canImport ? "Ready to import" : "Not recognized as a distribution sheet";
    const itemColumns = Array.isArray(candidate.itemColumns) ? candidate.itemColumns : [];
    const items = itemColumns.length
      ? itemColumns.map((item) => `<span class="sheet-item-chip">${escapeHtml(item.itemName)}</span>`).join("")
      : `<span class="sheet-empty-note">No uniform item columns detected</span>`;
    return `
      <article class="${classes} sheet-candidate">
        <div class="candidate-top">
          <label class="candidate-title">
            <input type="radio" name="sheetCandidate" value="${escapeHtml(candidate.sheetName)}" ${checked} ${disabled} />
            <span>${index + 1}. ${escapeHtml(candidate.sheetName)}</span>
          </label>
          <div class="sheet-status ${candidate.canImport ? "ready" : "unavailable"}">${status}</div>
        </div>
        <div class="sheet-facts">
          <div><span>Match score</span><strong>${escapeHtml(candidate.score ?? 0)}</strong></div>
          <div><span>Employee rows</span><strong>${escapeHtml(candidate.likelyRows ?? 0)}</strong></div>
          <div><span>Item columns</span><strong>${itemColumns.length}</strong></div>
          <div><span>Header row</span><strong>${escapeHtml(candidate.headerRow ?? "Not found")}</strong></div>
        </div>
        <section class="sheet-detail-block">
          <h4>Detected employee fields</h4>
          <div class="sheet-field-list">${renderDetectedColumns(candidate.columns)}</div>
        </section>
        <section class="sheet-detail-block">
          <h4>Detected uniform items <span>${itemColumns.length}</span></h4>
          <div class="sheet-item-list">${items}</div>
        </section>
        <section class="sheet-detail-block">
          <h4>Sample employee rows</h4>
          ${renderSampleRows(Array.isArray(candidate.sampleRows) ? candidate.sampleRows : [])}
        </section>
        ${warnings.length ? `<section class="sheet-warnings"><strong>Review these notes</strong><ul>${warnings.map((warning) => `<li>${escapeHtml(warning.replace(/^(WARNING|ERROR):\s*/i, ""))}</li>`).join("")}</ul></section>` : ""}
        ${!candidate.canImport && reasons.length ? `<p class="sheet-unavailable-reason">${escapeHtml(reasons.find((reason) => !/^(WARNING|ERROR):/i.test(reason)) || "This worksheet does not contain recognizable employee distribution data.")}</p>` : ""}
      </article>
    `;
  }).join("") || `<div class="sheet-empty-note sheet-no-candidates">No worksheets were found in this workbook.</div>`;
}

function renderHistory() {
  const historyEl = document.getElementById("importHistory");
  if (historyEl && state.imports) {
    historyEl.innerHTML = state.imports.map((row) => `
      <div class="history-item">
        <strong>${text(row.file_name)}</strong>
        <span>${text(row.imported_at)} | Sheet ${text(row.selected_sheet)} | Status: ${text(row.status)}</span>
        <span style="display:block; margin-top:4px;">Rows: ${row.total_rows} total | ${row.inserted_count} new | ${row.updated_count} updated | <b style="color:var(--red)">${row.failed_count} failed</b> | <b style="color:var(--amber)">${row.duplicate_count} dupes</b></span>
        <span style="display:block; margin-top:4px;">Generated ${row.generated_reviews} reviews in ${row.duration_ms}ms</span>
      </div>
    `).join("") || `<div class="empty">No imports yet.</div>`;
  }

  const auditEl = document.getElementById("auditLog");
  if (auditEl && state.audit) {
    auditEl.innerHTML = state.audit.map((row) => `
      <div class="history-item">
        <strong>${text(row.action)}</strong>
        <span>${text(row.created_at)} | ${text(row.details)}</span>
      </div>
    `).join("");
  }
}

// ISSUE 1 FIX: Page button now strictly owns the actual import execution.
document.getElementById("goImportBtn")?.addEventListener("click", async (e) => {
  e.preventDefault();
  try {
    clearImportError();
    if (!desktopApi) {
      showImportError("Excel import works only in the Electron desktop app.");
      return;
    }
    currentPreviewData = null;
    pendingInspection = null;
    document.getElementById("importPreviewModal")?.classList.remove("show");
    document.getElementById("importModal")?.classList.remove("show");
    setImporting(true);
    startProgress({ title: "Analyzing Workbook", description: "Inspecting worksheets and identifying employee distribution records.", kicker: "WORKBOOK ANALYSIS", immediate: true });
    toast("Analyzing workbook sheets before import.");
    const result = await window.uniformManager.chooseAndImportWorkbook();
    stopProgress();
    if (result.canceled) return;
    showImportModal(result.inspection);
    toast("Workbook analyzed. Please confirm the correct sheet.");
  } catch (error) {
    failProgress(error.message || "Workbook analysis failed.");
    await new Promise((resolve) => setTimeout(resolve, 900));
    stopProgress();
    const message = error.message || "Import failed.";
    showImportError(message);
    toast("Import failed. Details are shown on the dashboard.");
  } finally {
    setImporting(false);
  }
});
document.getElementById("closeImportModal")?.addEventListener("click", hideImportModal);

document.getElementById("sheetCandidates")?.addEventListener("change", (event) => {
  if (event.target.name !== "sheetCandidate") return;
  selectedSheetName = event.target.value;
  renderSheetCandidates();
});

document.getElementById("confirmImportBtn")?.addEventListener("click", async () => {
  if (!pendingInspection || !selectedSheetName) return;
  try {
    setImporting(true);
    document.getElementById("confirmImportBtn").disabled = true;
    toast(`Validating sheet ${selectedSheetName}...`);
    
    startProgress({ title: "Validating Records", description: "Checking the selected worksheet against application import rules.", kicker: "WORKBOOK VALIDATION" });
    const result = await window.uniformManager.previewImportSelectedSheet({
      filePath: pendingInspection.filePath,
      sheetName: selectedSheetName,
    });
    stopProgress();
    
    currentPreviewData = result.preview;
    hideImportModal();
    
    document.getElementById("previewTotal").textContent = currentPreviewData.summary.totalWorksheetRows;
    document.getElementById("previewValid").textContent = currentPreviewData.summary.validWorksheetRows;
    document.getElementById("previewErrors").textContent = currentPreviewData.summary.invalidWorksheetRows;
    document.getElementById("previewDuplicates").textContent = currentPreviewData.summary.duplicateWorksheetRows;
    document.getElementById("previewIssues").textContent = currentPreviewData.summary.generatedIssues;
    const identityNotice = document.getElementById("previewIdentityReview");
    const identityCount = Number(currentPreviewData.summary.employeeIdentityReviewCount || 0);
    if (identityNotice) {
      const missingUnits = Number(currentPreviewData.summary.missingUnitRows || 0);
      const messages = [];
      if (identityCount) messages.push(`${identityCount} identity case(s) will be staged in Duplicate Employees. Conflicting incoming distributions remain staged until you decide.`);
      if (missingUnits) messages.push(`${missingUnits} source row(s) have a missing unit. Records are retained; correct them in Employees before deduction approval.`);
      identityNotice.style.display = messages.length ? "block" : "none";
      identityNotice.textContent = messages.join(" ");
    }

    const reconciliation = currentPreviewData.reconciliation || { inserts: [], unchanged: [], reconciliationCases: [], duplicateExistingRows: 0 };
    const reconciliationPanel = document.getElementById("previewReconciliation");
    if (reconciliationPanel) {
      const cases = reconciliation.reconciliationCases || [];
      reconciliationPanel.innerHTML = `<h4 style="margin:0 0 8px;">Distribution reconciliation</h4>
        ${currentPreviewData.summary.duplicate ? `<p class="text-amber">This workbook content was already imported. By default it is skipped, preserving saved employee details, distributions and corrections. Select the option below only for a genuinely new batch.</p><label style="display:flex;gap:8px;align-items:flex-start;"><input id="forceDuplicateImportAsNew" type="checkbox"><span>Import these rows as a new distribution batch</span></label><p id="previewDuplicateSkipNotice" class="muted">No employee or distribution changes will be made.</p>` : ""}
        <div id="previewReconciliationDetails">
        <div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:8px;">
          <span>New distribution records to insert: <b id="previewNewDistributionCount">${Number(reconciliation.inserts?.length || 0)}</b></span>
          <span>Unchanged distribution records to skip: <b id="previewUnchangedDistributionCount">${Number(reconciliation.unchanged?.length || 0)}</b></span>
          <span>Changed distribution candidates: <b>${cases.length}</b></span>
          <span>Confirmed distribution updates: <b id="previewUpdatedDistributionCount">0</b></span>
        </div>
        ${reconciliation.duplicateExistingRows ? `<p class="text-amber">${Number(reconciliation.duplicateExistingRows)} duplicate signature row(s) already exist in the database. Existing records were left untouched.</p>` : ""}
        ${cases.length ? `<p class="muted">These rows resemble prior transactions, but no unique transaction ID is available. Choose whether each is a confirmed correction or a separate distribution. Records with Review Queue decisions cannot be updated here.</p>
          <div class="table-wrap" style="max-height:240px;overflow:auto;"><table><thead><tr><th>Sheet row</th><th>Employee / item</th><th>Existing record</th><th>Incoming</th><th>Decision</th></tr></thead><tbody>
            ${cases.map((entry) => {
              const issue = entry.issue || {};
              const candidates = entry.candidates || [];
              const options = candidates.map((candidate) => `<option value="update:${Number(candidate.id)}" ${candidate.hasDecisionHistory || candidate.alsoMatchesOtherIncoming ? "disabled" : ""}>Update #${Number(candidate.id)} · qty ${Number(candidate.quantity)}${candidate.hasDecisionHistory ? " · has review decisions" : candidate.alsoMatchesOtherIncoming ? " · matches multiple incoming rows" : ""}</option>`).join("");
              const existing = candidates.map((candidate) => `#${Number(candidate.id)} · row ${Number(candidate.source_row || 0)}<br>${(candidate.changedFields || []).map((change) => `<span class="text-amber"><b>${escapeHtml(change.label)}:</b> ${escapeHtml(change.existing || "—")} → ${escapeHtml(change.incoming || "—")}</span>`).join("<br>") || "No changed fields"}${candidate.hasDecisionHistory ? "<br>Review decision history exists; update is locked." : ""}`).join("<hr>") || "No unique candidate";
              const incoming = [issue.employee_code, issue.employee_name, issue.item_name, `qty ${Number(issue.quantity || 0)}`, issue.issue_period_label || "period not recorded", issue.unit || "unit not recorded", issue.godown || "godown not recorded"].map(escapeHtml).join(" · ");
              return `<tr><td>${Number(issue.source_row || entry.incomingIndex + 1)}</td><td>${escapeHtml(issue.employee_code)} · ${escapeHtml(issue.item_name)}</td><td>${existing}<br><small>${escapeHtml(entry.reason || "Needs review")}</small></td><td>${incoming}</td><td><select data-import-reconciliation="${Number(entry.incomingIndex)}"><option value="">Choose…</option>${options}<option value="insert">Import as new distribution</option></select></td></tr>`;
            }).join("")}
          </tbody></table></div>` : `<p class="muted" style="margin:0;">No ambiguous changed rows require a decision.</p>`}
        </div>
      `;
      currentPreviewData.reconciliationActions = {};
      currentPreviewData.forceDuplicateAsNew = false;
    }
    
    document.getElementById("previewErrorRows").innerHTML = currentPreviewData.validationErrors.map(e => `
        <tr><td>${e.row}</td><td>${escapeHtml(e.employee_code)}</td><td>${escapeHtml(e.employee_name)}</td><td class="${e.severity === "warning" ? "text-amber" : "reason"}">${escapeHtml(e.reason)}</td></tr>
    `).join("") || `<tr><td colspan="4" class="empty">No validation issues found on worksheet.</td></tr>`;
    
    refreshImportReconciliationControls();
    document.getElementById("importPreviewModal").classList.add("show");
  } catch (error) {
    failProgress(error.message || "Workbook validation failed.");
    await new Promise((resolve) => setTimeout(resolve, 900));
    stopProgress();
    showImportError(error.message || "Preview failed.");
    toast("Preview failed.");
  } finally {
    setImporting(false);
    document.getElementById("confirmImportBtn").disabled = !selectedSheetName;
  }
});

document.getElementById("cancelPreviewBtn")?.addEventListener("click", () => {
  currentPreviewData = null;
  document.getElementById("importPreviewModal").classList.remove("show");
});

function refreshImportReconciliationControls() {
  if (!currentPreviewData) return;
  const reconciliation = currentPreviewData.reconciliation || {};
  const actions = currentPreviewData.reconciliationActions || {};
  const forceDuplicateAsNew = Boolean(currentPreviewData.forceDuplicateAsNew);
  const skipDuplicate = Boolean(currentPreviewData.summary?.duplicate && !forceDuplicateAsNew);
  const details = document.getElementById("previewReconciliationDetails");
  if (details) details.style.display = skipDuplicate ? "none" : "";
  const skipNotice = document.getElementById("previewDuplicateSkipNotice");
  if (skipNotice) skipNotice.style.display = skipDuplicate ? "" : "none";
  const identityNotice = document.getElementById("previewIdentityReview");
  if (identityNotice) identityNotice.style.display = !skipDuplicate && identityNotice.textContent ? "block" : "none";
  for (const id of ["previewValidationPanel", "previewImportWarning"]) {
    const panel = document.getElementById(id);
    if (panel) panel.style.display = skipDuplicate ? "none" : "";
  }

  const totalCases = reconciliation.reconciliationCases?.length || 0;
  const selectedActions = Object.values(actions);
  const selectedInserts = selectedActions.filter(action => action === "insert").length;
  const selectedUpdates = selectedActions.filter(action => action.startsWith("update:")).length;
  const newCount = document.getElementById("previewNewDistributionCount");
  const updatedCount = document.getElementById("previewUpdatedDistributionCount");
  const unchangedCount = document.getElementById("previewUnchangedDistributionCount");
  if (newCount) newCount.textContent = String(Number(reconciliation.inserts?.length || 0) + selectedInserts + (forceDuplicateAsNew ? Number(reconciliation.unchanged?.length || 0) : 0));
  if (updatedCount) updatedCount.textContent = String(selectedUpdates);
  if (unchangedCount) unchangedCount.textContent = String(forceDuplicateAsNew ? 0 : Number(reconciliation.unchanged?.length || 0));
  const commitButton = document.getElementById("commitImportBtn");
  if (commitButton) {
    commitButton.textContent = skipDuplicate ? "Confirm — Skip Workbook" : "Confirm & Import to Database";
    commitButton.disabled = !skipDuplicate && Object.keys(actions).length < totalCases;
  }
}

document.getElementById("previewReconciliation")?.addEventListener("change", (event) => {
  if (!currentPreviewData) return;
  if (event.target.id === "forceDuplicateImportAsNew") {
    currentPreviewData.forceDuplicateAsNew = Boolean(event.target.checked);
    // Switching back to default skip also discards any staged update choices.
    currentPreviewData.reconciliationActions = {};
    for (const select of document.querySelectorAll("#previewReconciliation [data-import-reconciliation]")) select.value = "";
    refreshImportReconciliationControls();
    return;
  }
  const select = event.target.closest("[data-import-reconciliation]");
  if (!select || (currentPreviewData.summary?.duplicate && !currentPreviewData.forceDuplicateAsNew)) return;
  const key = String(Number(select.dataset.importReconciliation));
  if (select.value) currentPreviewData.reconciliationActions[key] = select.value;
  else delete currentPreviewData.reconciliationActions[key];
  refreshImportReconciliationControls();
});

document.getElementById("commitImportBtn")?.addEventListener("click", async () => {
  if (!currentPreviewData) return;
  try {
    setImporting(true);
    document.getElementById("commitImportBtn").disabled = true;
    
    document.getElementById("importPreviewModal").classList.remove("show");
    
    startProgress({ title: "Importing Uniform Records", description: "Saving validated employees and distributions, then calculating review quantities.", kicker: "DATABASE IMPORT" });
    
    const result = await window.uniformManager.commitImport(currentPreviewData);
    
    state = await window.uniformManager.getState({ distributionLimit });
    if (typeof window.refreshActualPriceData === 'function') await window.refreshActualPriceData();
    
    stopProgress();
    render();
    currentPreviewData = null;
    toast(result.summary.duplicate && !result.summary.duplicateAsNew ? "Workbook already imported. Saved employee details, distributions and corrections were preserved." : `Import complete: ${Number(result.summary.insertedDistributions || 0)} new, ${Number(result.summary.updatedDistributions || 0)} updated, ${Number(result.summary.skippedUnchangedDistributions || 0)} unchanged rows skipped${Number(result.summary.employeeIdentityReviewCount || 0) ? `; ${result.summary.employeeIdentityReviewCount} employee identity case(s) staged for review` : ""}.`);
  } catch (error) {
    stopProgress();
    showImportError(error.message || "Import failed.");
  } finally {
    setImporting(false);
    document.getElementById("commitImportBtn").disabled = false;
  }
});
