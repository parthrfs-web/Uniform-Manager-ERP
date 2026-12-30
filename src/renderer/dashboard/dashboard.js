function renderDashboard() {
  if (!state) return;
  document.getElementById("dbPath").textContent = state.dbPath || "Unknown";

  const activeEmployees = (state.employees || []).filter(employee => employee.status === 'Active').length;
  const { deducted: deductedCases = 0, held: heldCount = 0, waived: waivedCount = 0 } = state.dashboardReviewCaseCounts || {};
  const recoveredTotal = (state.salaryDeductions || []).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const missingRates = (state.missingDeductionRates || []).length;

  document.getElementById("dashActiveEmployees").textContent = activeEmployees;
  document.getElementById("dashPendingReviews").textContent = state.reviewPendingCount || 0;
  document.getElementById("dashMissingRates").textContent = missingRates;
  document.getElementById("dashFixRatesBtn").hidden = missingRates === 0;
  document.getElementById("dashRecovered").textContent = formatCompactMoney(recoveredTotal);

  document.getElementById("dashDeductedCases").textContent = deductedCases;
  document.getElementById("dashWaivedCases").textContent = waivedCount;
  document.getElementById("dashHeldCases").textContent = heldCount;
  renderLatestImport();
}

function render() {
  if (!state) return;
  renderDashboard();
  // Rendering Other Sub-modules
  renderEmployees();
  renderIssues();
  renderDeductions();
  renderReviews();
  renderPolicies();
  renderItems();
}

function renderLatestImport() {
  const latest = (state.imports || [])[0];
  const box = document.getElementById("lastImport");
  if (!latest) {
    box.className = "empty";
    box.textContent = "No workbook imported yet.";
    return;
  }

  box.className = "";
  const dateStr = (latest.imported_at || "").replace("T", " ").substring(0, 19);
  box.innerHTML = `<strong>${escapeHtml(latest.file_name)}</strong>${dateStr ? `<p class="muted">Imported: ${escapeHtml(dateStr)}</p>` : ""}`;
}

// ====== MODULE 10: BACKUP & RESTORE ======

document.getElementById("backupDbBtn")?.addEventListener("click", async () => {
  if (!desktopApi) return showImportError("Works only in Desktop App.");
  try {
    startProgress();
    document.getElementById("progressStatus").textContent = "Creating database backup...";
    const result = await window.uniformManager.backupDatabase();
    stopProgress();
    
    if (result && !result.canceled) {
      toast("Database backup created successfully.");
    } else {
      toast("Backup creation cancelled.");
    }
  } catch (error) {
    stopProgress();
    showImportError("Backup failed: " + error.message);
  }
});

document.getElementById("restoreDbBtn")?.addEventListener("click", async () => {
  if (!desktopApi) return showImportError("Works only in Desktop App.");
  
  const confirmMsg = "Are you sure you want to restore from a backup?\n\nWARNING: This will completely overwrite your current database. All unsaved changes and current data will be permanently lost.\n\nThe application will automatically restart after restoration completes.";
  if (!confirm(confirmMsg)) return;

  try {
    startProgress();
    document.getElementById("progressStatus").textContent = "Validating and restoring backup data...";
    const result = await window.uniformManager.restoreDatabase();
    
    // Note: If restoration is successful, app automatically kills process and relaunches.
    if (result && result.canceled) {
      stopProgress();
      toast("Restore operation cancelled.");
    }
  } catch (error) {
    stopProgress();
    showImportError("Restore failed: " + error.message);
  }
});

// =========================================

document.getElementById("resetAcknowledge")?.addEventListener("change", (event) => {
  document.getElementById("resetDataBtn").disabled = !event.target.checked;
});

document.getElementById("resetDataBtn")?.addEventListener("click", async () => {
  if (!desktopApi) return showImportError("Works only in Desktop App.");
  try {
    const result = await window.uniformManager.resetOperationalData();
    if (result.canceled) {
      toast("Reset cancelled.");
      return;
    }
    state = await window.uniformManager.getState({ distributionLimit });
    document.getElementById("resetAcknowledge").checked = false;
    document.getElementById("resetDataBtn").disabled = true;
    render();
    setView("dashboard");
    toast("Imported data reset. You can import again now.");
  } catch (error) {
    showImportError(error.message || "Reset failed.");
  }
});

let itemsAndPoliciesResetStep = 1;
const itemsAndPoliciesResetPhrase = "RESET ITEMS AND POLICIES";

function closeItemsAndPoliciesResetModal() {
  const modal = document.getElementById("resetItemsAndPoliciesModal");
  if (modal) modal.classList.remove("show");
  const input = document.getElementById("resetItemsAndPoliciesConfirmInput");
  if (input) input.value = "";
}

function renderItemsAndPoliciesResetStep(step) {
  itemsAndPoliciesResetStep = step;
  const modal = document.getElementById("resetItemsAndPoliciesModal");
  const title = document.getElementById("resetItemsAndPoliciesTitle");
  const message = document.getElementById("resetItemsAndPoliciesMessage");
  const inputWrap = document.getElementById("resetItemsAndPoliciesConfirmWrap");
  const input = document.getElementById("resetItemsAndPoliciesConfirmInput");
  const confirmButton = document.getElementById("confirmItemsAndPoliciesResetBtn");
  if (!modal || !title || !message || !inputWrap || !input || !confirmButton) return;

  input.value = "";
  inputWrap.style.display = "none";
  confirmButton.disabled = false;

  if (step === 1) {
    title.textContent = "Reset Items & Policies";
    message.textContent = "This will permanently delete inventory items, unit policies and annual free quantity policies. Actual item prices will be kept.\n\nOperational employee data will NOT be deleted.";
    confirmButton.textContent = "Continue";
  } else if (step === 2) {
    title.textContent = "Final Warning";
    message.textContent = "Inventory items, unit policies and annual free quantity policies will be deleted. Actual item prices and operational history will remain saved.\n\nAnnual free quantities and unit policies must be configured again as needed.\n\nOnly continue if you are preparing the application for a new company.";
    confirmButton.textContent = "I Understand";
  } else {
    title.textContent = "Type To Confirm";
    message.textContent = "Type exactly\n\nRESET ITEMS AND POLICIES";
    inputWrap.style.display = "block";
    confirmButton.textContent = "Reset";
    confirmButton.disabled = true;
    setTimeout(() => input.focus(), 0);
  }

  modal.classList.add("show");
}

document.getElementById("resetItemsAndPoliciesBtn")?.addEventListener("click", () => {
  if (!desktopApi) return showImportError("Works only in Desktop App.");
  renderItemsAndPoliciesResetStep(1);
});

document.getElementById("resetItemsAndPoliciesConfirmInput")?.addEventListener("input", (event) => {
  const confirmButton = document.getElementById("confirmItemsAndPoliciesResetBtn");
  if (confirmButton) confirmButton.disabled = event.target.value !== itemsAndPoliciesResetPhrase;
});

document.getElementById("cancelItemsAndPoliciesResetTop")?.addEventListener("click", closeItemsAndPoliciesResetModal);
document.getElementById("cancelItemsAndPoliciesResetBtn")?.addEventListener("click", closeItemsAndPoliciesResetModal);

document.getElementById("confirmItemsAndPoliciesResetBtn")?.addEventListener("click", async () => {
  if (itemsAndPoliciesResetStep < 3) {
    renderItemsAndPoliciesResetStep(itemsAndPoliciesResetStep + 1);
    return;
  }

  try {
    const result = await window.uniformManager.resetItemsAndPolicies();
    state = result.state || await window.uniformManager.getState({ distributionLimit });
    closeItemsAndPoliciesResetModal();
    render();
    toast(`Items and Policies reset. Cleared ${Number(result.deletedAnnualPolicies) || 0} annual entitlement(s).`);
  } catch (error) {
    showImportError(error.message || "Items and Policies reset failed.");
  }
});

let payrollArchiveDeleteStep = 1;
const payrollArchiveDeletePhrase = "DELETE PAYROLL ARCHIVE";

function closePayrollArchiveDeleteModal() {
  const modal = document.getElementById("deletePayrollArchiveModal");
  if (modal) modal.classList.remove("show");
  const input = document.getElementById("deletePayrollArchiveConfirmInput");
  if (input) input.value = "";
}

function renderPayrollArchiveDeleteStep(step) {
  payrollArchiveDeleteStep = step;
  const modal = document.getElementById("deletePayrollArchiveModal");
  const title = document.getElementById("deletePayrollArchiveTitle");
  const message = document.getElementById("deletePayrollArchiveMessage");
  const inputWrap = document.getElementById("deletePayrollArchiveConfirmWrap");
  const input = document.getElementById("deletePayrollArchiveConfirmInput");
  const confirmButton = document.getElementById("confirmPayrollArchiveDeleteBtn");
  if (!modal || !title || !message || !inputWrap || !input || !confirmButton) return;

  input.value = "";
  inputWrap.style.display = "none";
  confirmButton.disabled = false;

  if (step === 1) {
    title.textContent = "Delete Payroll Archive";
    message.textContent = "You are about to permanently delete ALL archived payroll reports.\n\nThis action cannot be undone.";
    confirmButton.textContent = "Continue";
  } else if (step === 2) {
    title.textContent = "Final Warning";
    message.textContent = "This will permanently delete every saved payroll register archive, including archived deduction, waiver and hold registers.\n\nHistorical payroll archive records will no longer be available.\n\nThis action is irreversible.";
    confirmButton.textContent = "I Understand";
  } else {
    title.textContent = "Type to Confirm";
    message.textContent = "To permanently delete the Payroll Archive,\n\ntype exactly\n\nDELETE PAYROLL ARCHIVE";
    inputWrap.style.display = "block";
    confirmButton.textContent = "Delete Forever";
    confirmButton.disabled = true;
    setTimeout(() => input.focus(), 0);
  }

  modal.classList.add("show");
}

document.getElementById("deletePayrollArchiveBtn")?.addEventListener("click", () => {
  if (!desktopApi) return showImportError("Works only in Desktop App.");
  if (!state?.payrollArchives || state.payrollArchives.length === 0) {
    toast("No archived payroll reports found.");
    return;
  }
  renderPayrollArchiveDeleteStep(1);
});

document.getElementById("deletePayrollArchiveConfirmInput")?.addEventListener("input", (event) => {
  const confirmButton = document.getElementById("confirmPayrollArchiveDeleteBtn");
  if (confirmButton) confirmButton.disabled = event.target.value !== payrollArchiveDeletePhrase;
});

document.getElementById("cancelPayrollArchiveDeleteTop")?.addEventListener("click", closePayrollArchiveDeleteModal);
document.getElementById("cancelPayrollArchiveDeleteBtn")?.addEventListener("click", closePayrollArchiveDeleteModal);

document.getElementById("confirmPayrollArchiveDeleteBtn")?.addEventListener("click", async () => {
  if (payrollArchiveDeleteStep < 3) {
    renderPayrollArchiveDeleteStep(payrollArchiveDeleteStep + 1);
    return;
  }

  try {
    startProgress();
    const statusEl = document.getElementById("progressStatus");
    if (statusEl) statusEl.textContent = "Deleting payroll archive...";
    const result = await window.uniformManager.deleteAllPayrollArchives();
    state = result.state || await window.uniformManager.getState({ distributionLimit });
    closePayrollArchiveDeleteModal();
    if (window.resetPayrollArchiveView) window.resetPayrollArchiveView();
    render();
    setView("deductions");
    stopProgress();
    toast(result.deleted ? "Payroll Archive deleted successfully." : "No archived payroll reports found.");
  } catch (error) {
    stopProgress();
    showImportError(error.message || "Payroll Archive deletion failed.");
  }
});
