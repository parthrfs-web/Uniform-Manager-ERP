const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { parseCandidate, buildValidatedImport, importWorkbook } = require('../src/main/import/smart-importer');

function writeWorkbook(dir, file, rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Employee Code', 'Employee Name', "Father's Name", 'Unit', 'Godown', 'Mobile', 'Designation', 'Issue Month', 'Jacket'],
    ...rows,
  ]), 'Distribution');
  const filePath = path.join(dir, file);
  XLSX.writeFile(workbook, filePath);
  return filePath;
}

async function newDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-identity-review-'));
  const db = await createDatabase(dir);
  db.upsertAnnualPolicy({ item_name: 'Jacket', financial_year: 2025, allowed_quantity: 0, status: 'Active' });
  db.upsertAnnualPolicy({ item_name: 'Jacket', financial_year: 2026, allowed_quantity: 0, status: 'Active' });
  return { dir, db };
}

async function main() {
  // A source alias and its master code represent two source identities but
  // intentionally resolve to one canonical employee record.
  const aliasAudit = await newDb();
  aliasAudit.db.bulkUpsertEmployees([{
    employee_code: 'MASTER-ALIAS', employee_name: 'Alias Person', father_name: 'Alias Parent',
    unit: 'Alias Unit', godown: 'Store', status: 'Active',
  }]);
  aliasAudit.db.save();
  const SQLAlias = await require('sql.js')();
  let aliasRaw = new SQLAlias.Database(fs.readFileSync(aliasAudit.db.dbPath));
  const masterId = aliasRaw.exec("SELECT id FROM employees WHERE employee_code = 'MASTER-ALIAS'")[0].values[0][0];
  aliasRaw.run('INSERT INTO employee_code_aliases (alias_code, employee_id, created_at) VALUES (?, ?, ?)', ['OLD-ALIAS', masterId, new Date().toISOString()]);
  fs.writeFileSync(aliasAudit.db.dbPath, Buffer.from(aliasRaw.export()));
  aliasRaw.close();
  const aliasDb = await createDatabase(aliasAudit.dir);
  const aliasWorkbook = writeWorkbook(aliasAudit.dir, 'alias-source-count.xlsx', [
    ['MASTER-ALIAS', 'Alias Person', 'Alias Parent', 'Alias Unit', 'Store', '', 'Guard', 'Jan 2026', 1],
    ['OLD-ALIAS', 'Alias Person', 'Alias Parent', 'Alias Unit', 'Store', '', 'Guard', 'Feb 2026', 1],
  ]);
  const aliasParsed = parseCandidate(aliasWorkbook);
  const aliasValidated = buildValidatedImport(aliasParsed, aliasDb.getState().employees, aliasDb.getEmployeeCodeAliases(),
    aliasDb.getEmployeeIdentityEvidence(aliasParsed.employees.map((employee) => employee.employee_code)));
  assert.strictEqual(aliasValidated.stats.expectedTotalEmployees, 2);
  assert.strictEqual(aliasValidated.validEmployees.length, 1, 'Both source codes should resolve to the one canonical employee.');
  assert.strictEqual(aliasValidated.validIssues.length, 2);
  assert(!aliasValidated.validationErrors.some((entry) => entry.reason.includes('CRITICAL AUDIT FAILURE')),
    'Canonical alias resolution must not fail the source-employee audit count.');

  // Existing legacy distributions with two names under one authoritative code
  // must surface as a computed potential conflict without changing records.
  const legacyConflict = await newDb();
  importWorkbook(writeWorkbook(legacyConflict.dir, 'legacy-uttam.xlsx', [[
    '8920', 'Uttam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Jun 2026', 2,
  ]]), legacyConflict.db);
  const legacyMaster = legacyConflict.db.getState().employees.find((row) => row.employee_code === '8920');
  legacyConflict.db.updateEmployee({ original_employee_code: '8920', employee_code: '8920', employee_name: 'Shivam Singh', father_name: 'Ramesh Singh', unit: 'Vigil Office', godown: 'Vigil Office', status: 'Active' });
  const juneIds = legacyConflict.db.getState({ distributionLimit: 1000 }).uniformIssues.map((row) => Number(row.id));
  const potential = legacyConflict.db.getEmployeeIdentityReviews().find((row) => row.isHistoricalConflict && row.employee_code === '8920');
  assert(potential, 'Legacy name conflicts must be visible even when no import identity case was staged.');
  assert.strictEqual(potential.candidates[0].employee_id, legacyMaster.id);
  assert.strictEqual(potential.conflictingHistoricalName, 'Uttam Singh');
  assert.strictEqual(potential.historicalRecordCount, 1);
  assert.match(potential.reason, /potential identity evidence/);
  assert.deepStrictEqual(legacyConflict.db.getEmployeeIdentityReviews().filter((row) => row.isHistoricalConflict && row.employee_code === '8920').map((row) => row.review_key), [potential.review_key], 'Historical detections must be stable across refreshes.');
  const legacySummary = legacyConflict.db.getReviewQueueStage1().find((row) => row.employee_code === '8920');
  assert.strictEqual(legacySummary.employee_name, 'Shivam Singh');
  assert(legacyConflict.db.getReviewQueueStage2('8920').every((row) => row.authoritative_employee_name === 'Shivam Singh'));
  const legacyState = legacyConflict.db.getState({ distributionLimit: 1000 });
  assert(legacyState.uniformIssueMatrix.rows.some((row) => row.employee_code === '8920' && row.employee_name === 'Uttam Singh' && row.authoritative_employee_name === 'Shivam Singh'), 'Register must show master identity and preserve the original distribution snapshot.');
  assert.deepStrictEqual(legacyState.uniformIssues.filter((row) => row.employee_code === '8920').map((row) => Number(row.id)), juneIds, 'Conflict detection must not rewrite distribution records.');

  // An existing employee code paired with a conflicting identity must be staged
  // before bulkUpsertEmployees can overwrite the existing employee master.
  const codeMismatch = await newDb();
  importWorkbook(writeWorkbook(codeMismatch.dir, 'existing-uttam.xlsx', [[
    '8920', 'Uttam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Jun 2026', 1,
  ]]), codeMismatch.db);
  const conflictingCodeWorkbook = writeWorkbook(codeMismatch.dir, 'same-code-conflict.xlsx', [[
    '8920', 'Shivam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Aug 2026', 1,
  ]]);
  const stagedCodeConflict = importWorkbook(conflictingCodeWorkbook, codeMismatch.db);
  assert.strictEqual(stagedCodeConflict.employeeIdentityReviewCount, 1, 'A different name on an existing code must be reviewed.');
  assert.strictEqual(codeMismatch.db.getState().employees.find((row) => row.employee_code === '8920').employee_name, 'Uttam Singh');
  assert.strictEqual(codeMismatch.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 1, 'Conflicting incoming distributions must remain unassigned while the existing distribution stays intact.');
  let codeReview = codeMismatch.db.getEmployeeIdentityReviews()[0];
  assert(codeReview.sameCodeIdentityConflict);
  assert.strictEqual(codeReview.candidates[0].employee_code, '8920');
  assert.match(codeReview.reason, /employee name/);
  codeMismatch.db.resolveEmployeeIdentityReview({ reviewId: codeReview.id, resolution: 'Same Employee', employeeId: codeReview.candidates[0].id });
  codeMismatch.db.recalculateReviewsForEmployee('8920');
  let codeState = codeMismatch.db.getState({ distributionLimit: 1000 });
  assert.strictEqual(codeState.employees.find((row) => row.employee_code === '8920').employee_name, 'Uttam Singh');
  assert.strictEqual(codeState.uniformIssues.length, 2);
  assert(codeState.uniformIssues.every((row) => row.employee_name === 'Uttam Singh'), 'Same Employee resolution stores the selected canonical identity on incoming distributions.');
  assert.strictEqual(codeMismatch.db.getReviewQueueStage1()[0].employee_name, 'Uttam Singh');
  assert(codeMismatch.db.getReviewQueueStage2('8920').every((row) => row.employee_name === 'Uttam Singh'), 'Older Review Queue snapshots and newly resolved records must present one identity.');
  assert.strictEqual(importWorkbook(conflictingCodeWorkbook, codeMismatch.db).duplicate, true);
  assert.strictEqual(codeMismatch.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 2);
  const sameEmployeeFollowUp = writeWorkbook(codeMismatch.dir, 'same-employee-follow-up.xlsx', [[
    '8920', 'Shivam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Sep 2026', 1,
  ]]);
  const sameEmployeeFollowUpResult = importWorkbook(sameEmployeeFollowUp, codeMismatch.db);
  assert.strictEqual(sameEmployeeFollowUpResult.employeeIdentityReviewCount, 0, 'A confirmed same-employee identity must be recognized in later imports.');
  assert(codeMismatch.db.getState({ distributionLimit: 1000 }).uniformIssues.some((row) => row.issue_period_label === 'Sep 2026' && row.employee_name === 'Uttam Singh'));

  const historicalNameConflict = await newDb();
  importWorkbook(writeWorkbook(historicalNameConflict.dir, 'history-uttam.xlsx', [[
    '8920', 'Uttam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Jun 2026', 1,
  ]]), historicalNameConflict.db);
  historicalNameConflict.db.bulkUpsertEmployees([{
    employee_code: '8920', employee_name: 'Shivam Singh', father_name: 'Ramesh Singh',
    unit: 'Vigil Office', godown: 'Vigil Office', status: 'Active',
  }]); // Models the existing import that overwrote the employee master.
  const historyMatch = importWorkbook(writeWorkbook(historicalNameConflict.dir, 'history-shivam.xlsx', [[
    '8920', 'Shivam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Aug 2026', 1,
  ]]), historicalNameConflict.db);
  assert.strictEqual(historyMatch.employeeIdentityReviewCount, 1, 'Conflicting saved distribution names must flag a code conflict even when the current employee row matches the incoming name.');
  const historicalCase = historicalNameConflict.db.getEmployeeIdentityReviews()[0];
  assert.match(historicalCase.reason, /Uttam Singh/);
  assert(historicalCase.candidates[0].distribution_name_history.some((entry) => entry.employee_name === 'Uttam Singh'));
  assert.strictEqual(historicalNameConflict.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 1, 'Legacy rows remain untouched while the identity case awaits review.');

  const alreadyPersistedConflict = await newDb();
  importWorkbook(writeWorkbook(alreadyPersistedConflict.dir, 'persisted-uttam.xlsx', [[
    '8920', 'Uttam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Jun 2026', 1,
  ]]), alreadyPersistedConflict.db);
  alreadyPersistedConflict.db.bulkUpsertEmployees([{
    employee_code: '8920', employee_name: 'Shivam Singh', father_name: 'Ramesh Singh',
    unit: 'Vigil Office', godown: 'Vigil Office', status: 'Active',
  }]);
  const persistedWorkbook = writeWorkbook(alreadyPersistedConflict.dir, 'already-persisted.xlsx', [[
    '8920', 'Shivam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Aug 2026', 1,
  ]]);
  const persistedParsed = require('../src/main/import/smart-importer').parseCandidate(persistedWorkbook);
  const persistedImportId = alreadyPersistedConflict.db.recordImport({ ...persistedParsed.summary, status: 'Completed' });
  const persistedIssue = persistedParsed.uniformIssues[0];
  alreadyPersistedConflict.db.save();
  const SQL = await require('sql.js')();
  const rawPersisted = new SQL.Database(fs.readFileSync(alreadyPersistedConflict.db.dbPath));
  rawPersisted.run(`INSERT INTO uniform_issues (import_id, employee_code, employee_name, unit, godown, item_name, quantity, issue_month, issue_year, issue_period_label, source_sheet, source_row, issued_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [persistedImportId, persistedIssue.employee_code, persistedIssue.employee_name,
    persistedIssue.unit, persistedIssue.godown, persistedIssue.item_name, persistedIssue.quantity, persistedIssue.issue_month,
    persistedIssue.issue_year, persistedIssue.issue_period_label, persistedIssue.source_sheet, persistedIssue.source_row, new Date().toISOString()]);
  fs.writeFileSync(alreadyPersistedConflict.db.dbPath, Buffer.from(rawPersisted.export()));
  rawPersisted.close();
  alreadyPersistedConflict.db = await createDatabase(alreadyPersistedConflict.dir);
  const persistedReviewImport = importWorkbook(persistedWorkbook, alreadyPersistedConflict.db);
  assert.strictEqual(persistedReviewImport.employeeIdentityReviewCount, 1, 'A completed workbook with a historical identity conflict is surfaced for review.');
  const persistedCase = alreadyPersistedConflict.db.getEmployeeIdentityReviews()[0];
  assert.throws(() => alreadyPersistedConflict.db.resolveEmployeeIdentityReview({
    reviewId: persistedCase.id, resolution: 'Different Employees', newEmployeeCode: '8921',
  }), /already saved under the conflicting employee code/);
  assert.strictEqual(alreadyPersistedConflict.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 2, 'Blocking a duplicate reassignment leaves the prior records unchanged.');
  assert.strictEqual(alreadyPersistedConflict.db.getEmployeeIdentityReviews()[0].status, 'Pending');

  const separateCodeMismatch = await newDb();
  importWorkbook(writeWorkbook(separateCodeMismatch.dir, 'existing-uttam.xlsx', [[
    '8920', 'Uttam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Jun 2026', 1,
  ]]), separateCodeMismatch.db);
  importWorkbook(writeWorkbook(separateCodeMismatch.dir, 'different-code-conflict.xlsx', [[
    '8920', 'Shivam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Aug 2026', 1,
  ]]), separateCodeMismatch.db);
  codeReview = separateCodeMismatch.db.getEmployeeIdentityReviews()[0];
  assert.throws(() => separateCodeMismatch.db.resolveEmployeeIdentityReview({
    reviewId: codeReview.id, resolution: 'Different Employees',
  }), /Enter a distinct employee code/);
  assert.throws(() => separateCodeMismatch.db.resolveEmployeeIdentityReview({
    reviewId: codeReview.id, resolution: 'Different Employees', newEmployeeCode: '8920',
  }), /already assigned/);
  const separateResolution = separateCodeMismatch.db.resolveEmployeeIdentityReview({
    reviewId: codeReview.id, resolution: 'Different Employees', newEmployeeCode: '8921',
  });
  assert.strictEqual(separateResolution.employeeCode, '8921');
  codeState = separateCodeMismatch.db.getState({ distributionLimit: 1000 });
  assert.strictEqual(codeState.employees.length, 2);
  assert.strictEqual(new Set(codeState.employees.map((row) => row.employee_code.toUpperCase())).size, 2);
  assert(codeState.uniformIssues.some((row) => row.employee_code === '8921' && row.employee_name === 'Shivam Singh'));
  assert.strictEqual(importWorkbook(writeWorkbook(separateCodeMismatch.dir, 'different-code-confirmed.xlsx', [[
    '8921', 'Shivam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Aug 2026', 1,
  ]]), separateCodeMismatch.db).insertedDistributions, 0, 'A follow-up import with the confirmed code must not duplicate the staged distribution.');
  const differentEmployeeFollowUp = writeWorkbook(separateCodeMismatch.dir, 'different-employee-follow-up.xlsx', [[
    '8920', 'Shivam Singh', 'Ramesh Singh', 'Vigil Office', 'Vigil Office', '', 'Worker', 'Sep 2026', 1,
  ]]);
  const differentEmployeeFollowUpResult = importWorkbook(differentEmployeeFollowUp, separateCodeMismatch.db);
  assert.strictEqual(differentEmployeeFollowUpResult.employeeIdentityReviewCount, 0, 'A resolved code conflict maps subsequent imports to the explicitly assigned code.');
  codeState = separateCodeMismatch.db.getState({ distributionLimit: 1000 });
  assert(codeState.uniformIssues.some((row) => row.employee_code === '8921' && row.issue_period_label === 'Sep 2026'));

  // Missing code creates an app-generated identity with explicit provenance.
  const same = await newDb();
  same.db.saveActualItemPrices([{ item_name: 'Jacket', actual_price: 75 }]);
  const firstPath = writeWorkbook(same.dir, 'first.xlsx', [['', 'Rahul Kumar', 'Ramesh Kumar', 'Reliance', 'Store', '', 'Guard', 'Jan 2026', 2]]);
  importWorkbook(firstPath, same.db);
  const existing = same.db.getState().employees[0];
  assert(/^EMP\d{6,}$/.test(existing.employee_code));
  assert.strictEqual(existing.imported_employee_code, 'BLANK');
  const initialReview = same.db.getReviewQueueStage2(existing.employee_code)[0];
  same.db.updateReview({ id: initialReview.id, approved_by: 'Identity Test', reason: 'Preserve existing Hold', quantity_decisions: { deduct: 0, waive: 0, hold: 2 } });
  const incomingPath = writeWorkbook(same.dir, 'second.xlsx', [['EMP1025', 'Rahul Kumar', 'Ramesh Kumar', 'Other Unit', 'New Store', '', 'Guard', 'Feb 2026', 1]]);
  const incoming = importWorkbook(incomingPath, same.db);
  assert.strictEqual(incoming.employeeIdentityReviewCount, 1, 'A strong match should be staged, not silently inserted.');
  assert.strictEqual(same.db.getState().employees.length, 1);
  assert.strictEqual(same.db.getState().uniformIssues.length, 1, 'Staged distributions must not be attributed before resolution.');
  let cases = same.db.getEmployeeIdentityReviews();
  assert.strictEqual(cases.length, 1);
  assert.strictEqual(cases[0].status, 'Pending');
  assert.match(cases[0].reason, /father name/);
  assert.strictEqual(cases[0].candidates[0].employee_code, existing.employee_code);
  assert.strictEqual(cases[0].importSources[0].file_name, 'second.xlsx');
  assert.strictEqual(cases[0].importSources[0].selected_sheet, 'Distribution');
  assert(cases[0].importSources[0].imported_at, 'Import date should come from the saved import batch.');
  assert.strictEqual(cases[0].candidates[0].distribution_history[0].item_name, 'Jacket');
  assert.strictEqual(Number(cases[0].candidates[0].distribution_history[0].actual_price), 75);
  assert.strictEqual(Number(cases[0].candidates[0].distribution_history[0].current_amount), 150);
  assert.strictEqual(cases[0].incoming.incoming_issues[0].unit, 'Other Unit', 'Unit changes must not prevent a match.');
  importWorkbook(writeWorkbook(same.dir, 'second-period.xlsx', [['EMP1025', 'Rahul Kumar', 'Ramesh Kumar', 'Other Unit', 'New Store', '', 'Guard', 'Mar 2026', 1]]), same.db);
  cases = same.db.getEmployeeIdentityReviews();
  assert.strictEqual(cases.length, 1, 'A second unresolved import should extend the existing review case.');
  assert.strictEqual(cases[0].incoming.incoming_issues.length, 2, 'No incoming distribution row may be lost while the case is pending.');
  const duplicateIncoming = importWorkbook(incomingPath, same.db);
  assert.strictEqual(duplicateIncoming.employeeIdentityReviewCount, 1, 'The same unresolved import should continue to surface its pending identity case.');
  assert.strictEqual(same.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 1, 'Reprocessing an unresolved import must not insert its distributions.');
  assert.strictEqual(same.db.getEmployeeIdentityReviews().length, 1, 'Repeated imports must not duplicate review cases.');
  same.db.resolveEmployeeIdentityReview({ reviewId: cases[0].id, resolution: 'Same Employee', employeeId: existing.id });
  same.db.recalculateReviewsForEmployee(existing.employee_code);
  let sameState = same.db.getState({ distributionLimit: 1000 });
  assert.strictEqual(sameState.employees.length, 1);
  assert(sameState.employeeCodeAliases.some((alias) => alias.alias_code === 'EMP1025' && alias.employee_code === existing.employee_code));
  assert.strictEqual(sameState.uniformIssues.length, 3);
  assert(sameState.uniformIssues.every((row) => row.employee_code === existing.employee_code));
  assert.strictEqual(sameState.reviews.filter((row) => row.employee_code === existing.employee_code).length, 2, 'Review records should remain scoped to their distribution units.');
  const preserved = same.db.getReviewQueueStage2(existing.employee_code).find((row) => row.unit === 'Reliance');
  assert.strictEqual(Number(preserved.sum_hold), 2, 'Existing Hold decision must remain intact after linking.');
  const newlyImportedReview = same.db.getReviewQueueStage2(existing.employee_code).find((row) => row.unit === 'Other Unit');
  assert.strictEqual(Number(newlyImportedReview.remaining_qty), 2, 'Only newly imported excess remains actionable in the transferred unit.');
  const aliasFollowUp = writeWorkbook(same.dir, 'alias-follow-up.xlsx', [['EMP1025', 'Rahul Kumar', 'Ramesh Kumar', 'Reliance', 'Store', '', 'Guard', 'Apr 2026', 1]]);
  assert.strictEqual(importWorkbook(aliasFollowUp, same.db).employeeIdentityReviewCount, 0, 'A linked code must be recognized by later imports.');
  const primaryFollowUp = writeWorkbook(same.dir, 'primary-follow-up.xlsx', [[existing.employee_code, 'Rahul Kumar', 'Ramesh Kumar', 'Reliance', 'Store', '', 'Guard', 'May 2026', 1]]);
  assert.strictEqual(importWorkbook(primaryFollowUp, same.db).employeeIdentityReviewCount, 0, 'The original generated code must remain recognized too.');
  sameState = same.db.getState({ distributionLimit: 1000 });
  assert.strictEqual(sameState.employees.length, 1);
  assert.strictEqual(sameState.employees[0].imported_employee_code, 'BLANK', 'Linking a code must preserve generated-code provenance.');
  assert.strictEqual(sameState.uniformIssues.length, 5);
  assert(sameState.uniformIssues.every((row) => row.employee_code === existing.employee_code));
  const resolvedCase = same.db.getEmployeeIdentityReviews().find((review) => Number(review.id) === Number(cases[0].id));
  assert.strictEqual(resolvedCase.status, 'Resolved');
  assert.strictEqual(resolvedCase.resolution, 'Same Employee');
  assert.strictEqual(resolvedCase.resolvedEmployee.employee_code, existing.employee_code);
  sameState = (await createDatabase(same.dir)).getState({ distributionLimit: 1000 });
  assert.strictEqual(sameState.employees.length, 1);
  assert.strictEqual(sameState.uniformIssues.length, 5, 'Linked history must persist after restart without double-counting.');

  // Different Employees keeps records independent even across a unit transfer.
  const separate = await newDb();
  importWorkbook(writeWorkbook(separate.dir, 'separate-first.xlsx', [['', 'Alex Singh', 'Mohan Singh', 'Reliance', 'Store', '', '', 'Jan 2026', 1]]), separate.db);
  const temp = separate.db.getState().employees[0];
  importWorkbook(writeWorkbook(separate.dir, 'separate-second.xlsx', [['A-900', 'Alex Singh', 'Mohan Singh', 'Transferred Unit', 'Store 2', '', '', 'Feb 2026', 2]]), separate.db);
  const separateCase = separate.db.getEmployeeIdentityReviews()[0];
  assert(separateCase);
  separate.db.resolveEmployeeIdentityReview({ reviewId: separateCase.id, resolution: 'Different Employees' });
  const separateState = separate.db.getState({ distributionLimit: 1000 });
  assert.strictEqual(separateState.employees.length, 2);
  assert.strictEqual(separateState.uniformIssues.filter((row) => row.employee_code === temp.employee_code).length, 1);
  assert.strictEqual(separateState.uniformIssues.filter((row) => row.employee_code === 'A-900').length, 1);
  assert.strictEqual(separateState.employeeCodeAliases.length, 0);

  // Same name alone is insufficient: differing fathers remain separate.
  const names = await newDb();
  importWorkbook(writeWorkbook(names.dir, 'name-first.xlsx', [['', 'Morgan Lee', 'Father One', 'Unit A', '', '', '', 'Jan 2026', 1]]), names.db);
  const mismatch = importWorkbook(writeWorkbook(names.dir, 'name-second.xlsx', [['M-2', 'Morgan Lee', 'Father Two', 'Unit A', '', '', '', 'Feb 2026', 1]]), names.db);
  assert.strictEqual(mismatch.employeeIdentityReviewCount, 0);
  assert.strictEqual(names.db.getState().employees.length, 2);
  assert.strictEqual(names.db.getEmployeeIdentityReviews().length, 0);

  // Occupied incoming code is shown as a conflict and cannot be linked silently.
  const conflict = await newDb();
  importWorkbook(writeWorkbook(conflict.dir, 'conflict-owner.xlsx', [['CODE-TAKEN', 'Other Person', 'Other Father', 'Unit X', '', '', '', 'Jan 2026', 1]]), conflict.db);
  importWorkbook(writeWorkbook(conflict.dir, 'conflict-temp.xlsx', [['', 'Taylor Park', 'Chris Park', 'Unit Y', '', '', '', 'Jan 2026', 1]]), conflict.db);
  const conflictCaseImport = importWorkbook(writeWorkbook(conflict.dir, 'conflict-incoming.xlsx', [['CODE-TAKEN', 'Taylor Park', 'Chris Park', 'Unit Z', '', '', '', 'Feb 2026', 1]]), conflict.db);
  assert.strictEqual(conflictCaseImport.employeeIdentityReviewCount, 1);
  const conflictCase = conflict.db.getEmployeeIdentityReviews()[0];
  assert.strictEqual(conflictCase.codeConflict, true);
  let linkRejected = false;
  const alternateCandidate = conflictCase.candidates.find((candidate) => candidate.employee_code !== 'CODE-TAKEN');
  try { conflict.db.resolveEmployeeIdentityReview({ reviewId: conflictCase.id, resolution: 'Same Employee', employeeId: alternateCandidate.id }); }
  catch (error) { linkRejected = /already assigned/.test(error.message); }
  assert(linkRejected, 'A conflicting real code must not link to a second employee identity.');
  assert.throws(() => conflict.db.resolveEmployeeIdentityReview({ reviewId: conflictCase.id, resolution: 'Different Employees' }), /Enter a distinct employee code/);
  const conflictResolved = conflict.db.resolveEmployeeIdentityReview({ reviewId: conflictCase.id, resolution: 'Different Employees', newEmployeeCode: 'CODE-NEW' });
  assert.strictEqual(conflictResolved.employeeCode, 'CODE-NEW');
  const conflictState = conflict.db.getState({ distributionLimit: 1000 });
  assert.strictEqual(new Set(conflictState.employees.map((employee) => employee.employee_code)).size, conflictState.employees.length);
  assert(conflictState.employees.some((employee) => employee.employee_code === conflictResolved.employeeCode));

  // Linking skips an exact distribution already present on the selected employee.
  const duplicateDistribution = await newDb();
  const duplicateSource = writeWorkbook(duplicateDistribution.dir, 'duplicate-source.xlsx', [['', 'Casey Doe', 'Jordan Doe', 'Unit A', 'Store', '', '', 'Jan 2026', 2]]);
  importWorkbook(duplicateSource, duplicateDistribution.db);
  const duplicateEmployee = duplicateDistribution.db.getState().employees[0];
  importWorkbook(writeWorkbook(duplicateDistribution.dir, 'duplicate-overlap.xlsx', [['C-20', 'Casey Doe', 'Jordan Doe', 'Unit A', 'Store', '', '', 'Jan 2026', 2]]), duplicateDistribution.db);
  const duplicateCase = duplicateDistribution.db.getEmployeeIdentityReviews().find((review) => review.status === 'Pending');
  const duplicateResolution = duplicateDistribution.db.resolveEmployeeIdentityReview({ reviewId: duplicateCase.id, resolution: 'Same Employee', employeeId: duplicateEmployee.id });
  assert.strictEqual(duplicateResolution.duplicateDistributionsSkipped, 1);
  assert.strictEqual(duplicateDistribution.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 1);

  // A second strong candidate makes the case explicitly ambiguous.
  const ambiguous = await newDb();
  importWorkbook(writeWorkbook(ambiguous.dir, 'ambig-first.xlsx', [['', 'Sam Reed', 'Pat Reed', 'Unit A', '', '', '', 'Jan 2026', 1]]), ambiguous.db);
  ambiguous.db.bulkUpsertEmployees([{ employee_code: 'TEMP-SECOND', imported_employee_code: 'BLANK', employee_name: 'Sam Reed', father_name: 'Pat Reed', unit: 'Unit B', status: 'Active' }]);
  importWorkbook(writeWorkbook(ambiguous.dir, 'ambig-incoming.xlsx', [['S-NEW', 'Sam Reed', 'Pat Reed', 'Unit C', '', '', '', 'Feb 2026', 1]]), ambiguous.db);
  const ambiguousCase = ambiguous.db.getEmployeeIdentityReviews()[0];
  assert(ambiguousCase && ambiguousCase.candidates.length === 2, 'Ambiguous identity cases must be presented for user selection.');

  console.log('PASS: employee identity queue stages strong matches, links aliases without rewriting history, separates identities, detects code conflicts, and deduplicates unresolved cases.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
