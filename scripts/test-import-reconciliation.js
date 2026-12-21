const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { parseCandidate, buildValidatedImport, importWorkbook } = require('../src/main/import/smart-importer');

function writeWorkbook(dir, filename, rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Employee Code', 'Employee Name', "Father's Name", 'Unit', 'Godown', 'Mobile', 'Designation', 'Issue Month', 'Jacket'],
    ...rows,
  ]), 'Distribution');
  const filePath = path.join(dir, filename);
  XLSX.writeFile(workbook, filePath);
  return filePath;
}

function writeWideWorkbook(dir, filename, rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Employee Code', 'Employee Name', "Father's Name", 'Unit', 'Godown', 'Mobile', 'Designation', 'Issue Month', 'Jacket', 'Shirt', 'Pant', 'Belt', 'Boots'],
    ...rows,
  ]), 'Distribution');
  const filePath = path.join(dir, filename);
  XLSX.writeFile(workbook, filePath);
  return filePath;
}

async function createTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-import-reconcile-'));
  const db = await createDatabase(dir);
  db.upsertAnnualPolicy({ item_name: 'Jacket', financial_year: 2025, allowed_quantity: 1000, status: 'Active' });
  db.upsertAnnualPolicy({ item_name: 'Jacket', financial_year: 2026, allowed_quantity: 1000, status: 'Active' });
  return { dir, db };
}

function previewPlan(db, filePath) {
  const parsed = parseCandidate(filePath);
  const state = db.getState({ distributionLimit: 1000 });
  const validated = buildValidatedImport(parsed, state.employees, state.employeeCodeAliases || []);
  assert.strictEqual(validated.validationErrors.length, 0);
  return db.previewUniformIssueReconciliation(validated.validIssues, parsed.summary.filePath);
}

async function main() {
  const test = await createTestDb();
  const initialRows = Array.from({ length: 100 }, (_, index) => [
    `EMP${String(index + 1).padStart(6, '0')}`, `Employee ${index + 1}`, `Father ${index + 1}`,
    'Unit A', 'Store', '', 'Worker', 'Jan 2026', index + 1,
  ]);
  const firstWorkbook = writeWorkbook(test.dir, 'baseline.xlsx', initialRows);
  let summary = importWorkbook(firstWorkbook, test.db);
  assert.strictEqual(summary.insertedDistributions, 100);
  const refreshedState = test.db.getState({ distributionLimit: 1000 });
  assert.strictEqual(refreshedState.uniformIssues.length, 100, 'Dashboard state refresh after import must expose all persisted rows.');
  assert.strictEqual(refreshedState.uniformIssueCount, 100);
  assert.strictEqual(refreshedState.imports[0].status, 'Completed');
  test.db = await createDatabase(test.dir);
  const reopenedState = test.db.getState({ distributionLimit: 1000 });
  assert.strictEqual(reopenedState.uniformIssues.length, 100, 'Persisted distribution records must remain available after application reopen.');
  assert.strictEqual(reopenedState.uniformIssueCount, 100, 'Reopened database state must recalculate the same distribution count.');
  assert.strictEqual(reopenedState.imports[0].status, 'Completed');
  const reopenedParsed = parseCandidate(firstWorkbook, 'Distribution');
  const reopenedValidation = buildValidatedImport(reopenedParsed, reopenedState.employees, reopenedState.employeeCodeAliases || []);
  assert.strictEqual(reopenedParsed.summary.expectedMetrics.expectedTotalEmployees, 100);
  assert.strictEqual(reopenedParsed.summary.expectedMetrics.expectedTotalIssues, 100);
  assert.strictEqual(reopenedParsed.summary.expectedMetrics.expectedTotalQuantity, 5050);
  assert.strictEqual(reopenedValidation.stats.generatedIssues, 100, 'Reopened app data must produce the same recalculated preview issue count.');
  assert.strictEqual(reopenedValidation.stats.generatedQuantity, 5050);
  assert.strictEqual(reopenedValidation.validationErrors.length, 0);
  const originalRecords = reopenedState.uniformIssues.slice().sort((a, b) => a.id - b.id);

  // Rows with no employee identity are excluded by parsing before validation totals are calculated.
  const invalidIdentityWorkbook = writeWorkbook(test.dir, 'invalid-identity-row.xlsx', [
    ['VALID-IDENTITY', 'Valid Employee', 'Valid Father', 'Unit A', 'Store', '', 'Worker', 'Jan 2026', 2],
    ['', '', '', 'Unit A', 'Store', '', 'Worker', 'Jan 2026', 99],
  ]);
  const invalidIdentityParsed = parseCandidate(invalidIdentityWorkbook, 'Distribution');
  const invalidIdentityValidated = buildValidatedImport(invalidIdentityParsed, reopenedState.employees, reopenedState.employeeCodeAliases || []);
  assert(invalidIdentityParsed.summary.skipped >= 1, 'A source row without employee identity must be excluded during parsing.');
  assert.strictEqual(invalidIdentityParsed.summary.expectedMetrics.expectedTotalIssues, 1);
  assert.strictEqual(invalidIdentityParsed.summary.expectedMetrics.expectedTotalQuantity, 2);
  assert.strictEqual(invalidIdentityValidated.stats.generatedIssues, 1);
  assert.strictEqual(invalidIdentityValidated.stats.generatedQuantity, 2);
  assert.strictEqual(invalidIdentityValidated.validationErrors.length, 0);

  // Same logical data under a different filename is still already imported.
  const unchangedWorkbook = writeWorkbook(test.dir, 'renamed-baseline.xlsx', initialRows);
  summary = importWorkbook(unchangedWorkbook, test.db);
  assert.strictEqual(summary.duplicate, true);
  assert.strictEqual(summary.insertedDistributions || 0, 0);
  assert.strictEqual(test.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 100);
  summary = importWorkbook(unchangedWorkbook, test.db);
  assert.strictEqual(summary.duplicate, true, 'Third consecutive exact re-import remains a no-op.');
  assert.strictEqual(test.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 100);

  // A re-ordered workbook changes its content hash, but the row multiset still reconciles exactly.
  const reorderedWorkbook = writeWorkbook(test.dir, 'reordered.xlsx', [...initialRows].reverse());
  summary = importWorkbook(reorderedWorkbook, test.db);
  assert.strictEqual(summary.insertedDistributions, 0);
  assert.strictEqual(summary.skippedUnchangedDistributions, 100);
  assert.strictEqual(test.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 100);

  // Two changed quantities are previewed as ambiguous changes, not added as new records.
  const changedRows = initialRows.map((row) => [...row]);
  changedRows[4][8] += 10;
  changedRows[79][8] += 20;
  const changedWorkbook = writeWorkbook(test.dir, 'edited.xlsx', changedRows);
  const changedPlan = previewPlan(test.db, changedWorkbook);
  assert.strictEqual(changedPlan.unchanged.length, 98);
  assert.strictEqual(changedPlan.reconciliationCases.length, 2);
  assert.strictEqual(changedPlan.inserts.length, 0);
  assert(changedPlan.reconciliationCases.every((entry) => entry.candidates[0].changedFields.some((change) => change.field === 'quantity')));
  assert.throws(() => importWorkbook(changedWorkbook, test.db), /Resolve the changed distribution/);
  assert.strictEqual(test.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 100);
  const choices = Object.fromEntries(changedPlan.reconciliationCases.map((item) => [item.incomingIndex, `update:${item.candidates[0].id}`]));
  summary = importWorkbook(changedWorkbook, test.db, { reconciliationActions: choices });
  assert.strictEqual(summary.updatedDistributions, 2);
  assert.strictEqual(summary.skippedUnchangedDistributions, 98);
  let records = test.db.getState({ distributionLimit: 1000 }).uniformIssues.slice().sort((a, b) => a.id - b.id);
  assert.strictEqual(records.length, 100);
  assert.strictEqual(Number(records[4].quantity), Number(initialRows[4][8]) + 10);
  assert.strictEqual(Number(records[79].quantity), Number(initialRows[79][8]) + 20);
  for (let index = 0; index < 100; index += 1) {
    if (![4, 79].includes(index)) assert.strictEqual(Number(records[index].quantity), Number(originalRecords[index].quantity));
  }

  // Three genuinely new rows insert once; a re-import inserts none.
  const extendedRows = [...changedRows,
    ['NEW-1', 'New Employee 1', 'New Father 1', 'Unit B', 'Store', '', 'Worker', 'Feb 2026', 1],
    ['NEW-2', 'New Employee 2', 'New Father 2', 'Unit B', 'Store', '', 'Worker', 'Feb 2026', 2],
    ['NEW-3', 'New Employee 3', 'New Father 3', 'Unit B', 'Store', '', 'Worker', 'Feb 2026', 3],
  ];
  const extendedWorkbook = writeWorkbook(test.dir, 'extended.xlsx', extendedRows);
  const newPlan = previewPlan(test.db, extendedWorkbook);
  assert.strictEqual(newPlan.inserts.length, 3);
  assert.strictEqual(newPlan.unchanged.length, 100);
  assert.strictEqual(newPlan.reconciliationCases.length, 0);
  summary = importWorkbook(extendedWorkbook, test.db);
  assert.strictEqual(summary.insertedDistributions, 3);
  assert.strictEqual(test.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 103);
  summary = importWorkbook(extendedWorkbook, test.db);
  assert.strictEqual(summary.duplicate, true);
  assert.strictEqual(test.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 103);

  const twoCaseRows = [...changedRows,
    ['TWO-NEW-1', 'Two New Employee 1', 'Two New Father 1', 'Unit B', 'Store', '', 'Worker', 'Feb 2026', 1],
    ['TWO-NEW-2', 'Two New Employee 2', 'Two New Father 2', 'Unit B', 'Store', '', 'Worker', 'Feb 2026', 2],
  ];
  const twoCaseWorkbook = writeWorkbook(test.dir, 'two-appended.xlsx', twoCaseRows);
  const twoCaseBefore = testIssueCount(test.db);
  assert.strictEqual(previewPlan(test.db, twoCaseWorkbook).inserts.length, 2);
  summary = importWorkbook(twoCaseWorkbook, test.db);
  assert.strictEqual(summary.insertedDistributions, 2);
  assert.strictEqual(testIssueCount(test.db), twoCaseBefore + 2, 'Persisted record count must increase by exactly two.');

  const fiveMoreRows = [...extendedRows, ...Array.from({ length: 5 }, (_, index) => [
    `FIVE-NEW-${index + 1}`, `Five New Employee ${index + 1}`, `Five New Father ${index + 1}`,
    'Unit C', 'Store', '', 'Worker', 'Mar 2026', index + 1,
  ])];
  const fiveMoreWorkbook = writeWorkbook(test.dir, 'five-appended.xlsx', fiveMoreRows);
  const fiveMoreBefore = testIssueCount(test.db);
  const fivePlan = previewPlan(test.db, fiveMoreWorkbook);
  assert.strictEqual(fivePlan.inserts.length, 5);
  assert.strictEqual(fivePlan.unchanged.length, 103);
  summary = importWorkbook(fiveMoreWorkbook, test.db);
  assert.strictEqual(summary.insertedDistributions, 5);
  assert.strictEqual(testIssueCount(test.db), fiveMoreBefore + 5, 'Persisted record count must increase by exactly five.');

  // Reproduce the reported worksheet-row versus item-level reconciliation counts.
  const wide = await createTestDb();
  for (const itemName of ['Shirt', 'Pant', 'Belt', 'Boots']) {
    wide.db.upsertAnnualPolicy({ item_name: itemName, financial_year: 2026, allowed_quantity: 1000, status: 'Active' });
  }
  const wideRows = Array.from({ length: 770 }, (_, index) => {
    const hasFifthItem = index < 515;
    return [
      `WIDE${String(index + 1).padStart(6, '0')}`, `Wide Employee ${index + 1}`, `Wide Father ${index + 1}`,
      'Wide Unit', 'Wide Store', '', 'Worker', 'Jun 2026', 1, 1, 1, 1, hasFifthItem ? 1 : 0,
    ];
  });
  const widePath = writeWideWorkbook(wide.dir, 'stock-report.xlsx', wideRows);
  summary = importWorkbook(widePath, wide.db);
  assert.strictEqual(summary.totalWorksheetRows, 770);
  assert.strictEqual(summary.insertedDistributions, 3595);
  assert.strictEqual(testIssueCount(wide.db), 3595);
  const appendedRows = [
    ['WIDE-NEW-1', 'New Case One', 'New Father One', 'Wide Unit', 'Wide Store', '', 'Worker', 'Jun 2026', 1, 1, 1, 1, 1],
    ['WIDE-NEW-2', 'New Case Two', 'New Father Two', 'Wide Unit', 'Wide Store', '', 'Worker', 'Jun 2026', 1, 1, 1, 1, 1],
  ];
  const updatedWidePath = writeWideWorkbook(wide.dir, 'stock-report.xlsx', [...wideRows, ...appendedRows]);
  const widePlan = previewPlan(wide.db, updatedWidePath);
  assert.strictEqual(widePlan.totalIncoming, 3605);
  assert.strictEqual(widePlan.unchanged.length, 3595);
  assert.strictEqual(widePlan.inserts.length, 10);
  assert.strictEqual(widePlan.reconciliationCases.length, 0);
  summary = importWorkbook(updatedWidePath, wide.db);
  assert.strictEqual(summary.totalWorksheetRows, 772);
  assert.strictEqual(summary.validWorksheetRows, 772);
  assert.strictEqual(summary.generatedIssues, 3605);
  assert.strictEqual(summary.insertedDistributions, 10);
  assert.strictEqual(summary.skippedUnchangedDistributions, 3595);
  assert.strictEqual(testIssueCount(wide.db), 3605);
  assert.strictEqual(importWorkbook(updatedWidePath, wide.db).duplicate, true);
  assert.strictEqual(testIssueCount(wide.db), 3605, 'Re-importing the same 772-row workbook must not add distributions.');

  // A reused employee/source row under a changed reporting period is ambiguous:
  // preserve the original period and require the user to confirm a new distribution.
  const changedPeriod = await createTestDb();
  const periodRow = ['PERIOD-1', 'Period Person', 'Period Father', 'Unit P', 'Store', '', 'Worker', 'Aug 2026', 2];
  const augustWorkbook = writeWorkbook(changedPeriod.dir, 'period-august.xlsx', [periodRow]);
  importWorkbook(augustWorkbook, changedPeriod.db);
  const septemberWorkbook = writeWorkbook(changedPeriod.dir, 'period-august.xlsx', [
    [...periodRow.slice(0, 7), 'Sep 2026', periodRow[8]],
  ]);
  const septemberPlan = previewPlan(changedPeriod.db, septemberWorkbook);
  assert.strictEqual(septemberPlan.reconciliationCases.length, 1);
  assert.strictEqual(septemberPlan.inserts.length, 0);
  assert.throws(() => importWorkbook(septemberWorkbook, changedPeriod.db), /Resolve the changed distribution/);
  assert.strictEqual(testIssueCount(changedPeriod.db), 1, 'An unresolved period change must not be imported or replace the August record.');
  const septemberCase = septemberPlan.reconciliationCases[0];
  summary = importWorkbook(septemberWorkbook, changedPeriod.db, {
    reconciliationActions: { [septemberCase.incomingIndex]: 'insert' },
  });
  assert.strictEqual(summary.insertedDistributions, 1);
  let periodIssues = changedPeriod.db.getState({ distributionLimit: 1000 }).uniformIssues;
  assert.strictEqual(periodIssues.length, 2);
  assert(periodIssues.some((row) => row.issue_period_label === 'Aug 2026'));
  assert(periodIssues.some((row) => row.issue_period_label === 'Sep 2026'));
  assert.strictEqual(importWorkbook(septemberWorkbook, changedPeriod.db).duplicate, true);
  assert.strictEqual(testIssueCount(changedPeriod.db), 2, 'Reprocessing a confirmed September transaction must not duplicate it.');

  const relabelPeriod = await createTestDb();
  const relabelWorkbook = writeWorkbook(relabelPeriod.dir, 'relabel.xlsx', [periodRow]);
  importWorkbook(relabelWorkbook, relabelPeriod.db);
  const relabelSeptember = writeWorkbook(relabelPeriod.dir, 'relabel.xlsx', [
    [...periodRow.slice(0, 7), 'Sep 2026', periodRow[8]],
  ]);
  const relabelPlan = previewPlan(relabelPeriod.db, relabelSeptember);
  const relabelCase = relabelPlan.reconciliationCases[0];
  assert(relabelCase && !relabelCase.candidates[0].hasDecisionHistory);
  summary = importWorkbook(relabelSeptember, relabelPeriod.db, {
    reconciliationActions: { [relabelCase.incomingIndex]: `update:${relabelCase.candidates[0].id}` },
  });
  assert.strictEqual(summary.updatedDistributions, 1);
  const relabeledIssues = relabelPeriod.db.getState({ distributionLimit: 1000 }).uniformIssues;
  assert.strictEqual(relabeledIssues.length, 1);
  assert.strictEqual(relabeledIssues[0].issue_period_label, 'Sep 2026', 'Explicitly relabeling an undecided source row updates only that distribution.');

  // Identical-looking transactions preserve multiplicity: two rows, then one new duplicate row.
  const repeated = await createTestDb();
  const repeatedRow = ['R-1', 'Repeat Person', 'Repeat Father', 'Unit R', 'Store', '', '', 'Mar 2026', 5];
  const twoRows = writeWorkbook(repeated.dir, 'two-repeats.xlsx', [repeatedRow, repeatedRow]);
  assert.strictEqual(importWorkbook(twoRows, repeated.db).insertedDistributions, 2);
  const threeRows = writeWorkbook(repeated.dir, 'three-repeats.xlsx', [repeatedRow, repeatedRow, repeatedRow]);
  assert.strictEqual(importWorkbook(threeRows, repeated.db).insertedDistributions, 1);
  assert.strictEqual(repeated.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 3);

  // A failed reconciliation leaves a Processing batch; retry reuses the batch and rows idempotently.
  const retry = await createTestDb();
  const retryWorkbook = writeWorkbook(retry.dir, 'retry.xlsx', [['RETRY-1', 'Retry Person', 'Retry Father', 'Unit X', 'Store', '', '', 'Apr 2026', 2]]);
  const apply = retry.db.applyUniformIssueReconciliation;
  let failed = false;
  retry.db.applyUniformIssueReconciliation = function(...args) {
    if (!failed) { failed = true; throw new Error('Synthetic transaction failure before issue writes'); }
    return apply.apply(this, args);
  };
  assert.throws(() => importWorkbook(retryWorkbook, retry.db), /Synthetic transaction failure/);
  assert.strictEqual(retry.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 0);
  assert.strictEqual(retry.db.getState().employees.length, 1, 'Earlier employee upsert remains safe to retry.');
  retry.db.applyUniformIssueReconciliation = apply;
  assert.strictEqual(importWorkbook(retryWorkbook, retry.db).insertedDistributions, 1);
  assert.strictEqual(retry.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 1);

  // A distribution with decision history cannot be overwritten by a workbook correction.
  const protectedCase = await createTestDb();
  protectedCase.db.upsertAnnualPolicy({ item_name: 'Jacket', financial_year: 2026, allowed_quantity: 0, status: 'Active' });
  const protectedInitial = writeWorkbook(protectedCase.dir, 'protected.xlsx', [['PROTECTED-1', 'Protected Person', 'Protected Father', 'Unit P', 'Store', '', '', 'May 2026', 2]]);
  importWorkbook(protectedInitial, protectedCase.db);
  protectedCase.db.upsertPolicy({ unit: "Unit P", item_name: "Jacket", yearly_entitlement: 0, item_cost: 100 });
  const protectedReview = protectedCase.db.getReviewQueueStage2('PROTECTED-1').find((row) => row.child_items?.length);
  const protectedItem = protectedReview.child_items[0];
  protectedCase.db.updateReview({ id: protectedReview.id, approved_by: 'Reconciliation Test', reason: 'Preserve decision', quantity_decisions: { deduct: 2, waive: 0, hold: 0 } });
  const protectedChanged = writeWorkbook(protectedCase.dir, 'protected-changed.xlsx', [['PROTECTED-1', 'Protected Person', 'Protected Father', 'Unit P', 'Store', '', '', 'May 2026', 3]]);
  const protectedPlan = previewPlan(protectedCase.db, protectedChanged);
  const protectedMatch = protectedPlan.reconciliationCases[0];
  assert(protectedMatch.candidates[0].hasDecisionHistory);
  assert.throws(() => importWorkbook(protectedChanged, protectedCase.db, { reconciliationActions: { [protectedMatch.incomingIndex]: `update:${protectedItem.uniform_issue_id}` } }), /Review Queue decision history/);
  assert.strictEqual(testIssueCount(protectedCase.db), 1);
  assert.strictEqual(Number(protectedCase.db.getReviewQueueStage2('PROTECTED-1').find((row) => row.id === protectedReview.id).child_items[0].deducted_quantity), 2);

  // Exact content is skipped by default, but an explicit choice can represent a genuine identical-looking new batch.
  const identicalNewBatch = await createTestDb();
  const identicalWorkbook = writeWorkbook(identicalNewBatch.dir, 'identical-batch.xlsx', [['IDENTICAL-1', 'Identical Person', 'Identical Father', 'Unit I', 'Store', '', '', 'Jun 2026', 1]]);
  importWorkbook(identicalWorkbook, identicalNewBatch.db);
  summary = importWorkbook(identicalWorkbook, identicalNewBatch.db, { forceDuplicateAsNew: true });
  assert.strictEqual(summary.insertedDistributions, 1);
  assert.strictEqual(identicalNewBatch.db.getState({ distributionLimit: 1000 }).uniformIssues.length, 2);

  // A mid-batch SQL failure rolls distribution writes back; the same processing batch can then retry.
  const atomicRetry = await createTestDb();
  const atomicWorkbook = writeWorkbook(atomicRetry.dir, 'atomic-retry.xlsx', [
    ['ATOMIC-1', 'Atomic One', 'Father One', 'Unit A', 'Store', '', '', 'Jul 2026', 1],
    ['ATOMIC-2', 'Atomic Two', 'Father Two', 'Unit A', 'Store', '', '', 'Jul 2026', 2],
  ]);
  atomicRetry.db.save();
  const SQL = await require('sql.js')();
  let raw = new SQL.Database(fs.readFileSync(atomicRetry.db.dbPath));
  raw.run("CREATE TRIGGER test_abort_second_distribution BEFORE INSERT ON uniform_issues WHEN NEW.source_row = 3 BEGIN SELECT RAISE(ABORT, 'Synthetic mid-batch failure'); END;");
  fs.writeFileSync(atomicRetry.db.dbPath, Buffer.from(raw.export()));
  raw.close();
  let atomicDb = await createDatabase(atomicRetry.dir);
  assert.throws(() => importWorkbook(atomicWorkbook, atomicDb), /Synthetic mid-batch failure/);
  assert.strictEqual(testIssueCount(atomicDb), 0, 'A failed distribution transaction must roll back every row in the batch.');
  assert.strictEqual(atomicDb.hasImportHash(require('../src/main/import/smart-importer').parseCandidate(atomicWorkbook).summary.importHash), false, 'A failed Processing batch must remain retryable, not look complete.');
  raw = new SQL.Database(fs.readFileSync(atomicDb.dbPath));
  raw.run('DROP TRIGGER test_abort_second_distribution');
  fs.writeFileSync(atomicDb.dbPath, Buffer.from(raw.export()));
  raw.close();
  atomicDb = await createDatabase(atomicRetry.dir);
  assert.strictEqual(importWorkbook(atomicWorkbook, atomicDb).insertedDistributions, 2);
  assert.strictEqual(testIssueCount(atomicDb), 2);

  // A legacy completed hash whose batch is missing rows is reconciled instead of being blindly discarded.
  const legacyPartial = await createTestDb();
  const partialWorkbook = writeWorkbook(legacyPartial.dir, 'legacy-partial.xlsx', [['PARTIAL-1', 'Partial Person', 'Partial Father', 'Unit L', 'Store', '', '', 'Aug 2026', 1]]);
  const partialSummary = parseCandidate(partialWorkbook).summary;
  legacyPartial.db.recordImport(partialSummary); // models an older batch marked complete before all issue rows were saved
  assert.strictEqual(importWorkbook(partialWorkbook, legacyPartial.db).insertedDistributions, 1);
  assert.strictEqual(testIssueCount(legacyPartial.db), 1);

  console.log('PASS: 100-row repeats and reordered rows reconciled, two edits reviewed and reconciled, 3 new rows inserted once, identical transaction multiplicity retained, explicit identical-batch import works, decision history is protected, failed SQL retries safely, and partial legacy batches are repaired.');
}

function testIssueCount(db) { return db.getState({ distributionLimit: 10000 }).uniformIssues.length; }

main().catch((error) => { console.error(error); process.exitCode = 1; });
