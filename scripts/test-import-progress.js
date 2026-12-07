const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const XLSX = require('xlsx');

const workerPath = path.join(__dirname, '../src/main/import/import-worker.js');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-import-progress-'));
const workbookPath = path.join(tempDir, 'progress-fixture.xlsx');
const workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
  ['Employee Code', 'Employee Name', 'Father Name', 'Unit', 'Godown', 'Month', 'Shirt'],
  ['PROG-1', 'Progress Fixture', 'Parent Fixture', 'UNIT-A', 'Store', 'Apr 2025', 1],
]), 'Sheet1');
XLSX.writeFile(workbook, workbookPath);

function runWorker(message) {
  return new Promise((resolve, reject) => {
    const child = fork(workerPath, [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const progress = [];
    let settled = false;
    const timeout = setTimeout(() => finish(new Error('Import worker progress test timed out.')), 10000);
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.removeAllListeners();
      if (!child.killed) child.kill();
      if (error) reject(error);
      else resolve({ progress, result });
    }
    child.on('message', (msg) => {
      if (msg?.type === 'progress') progress.push(msg.data);
      else if (msg?.ok) finish(null, msg.parsed || msg.inspection);
      else finish(new Error(msg?.error?.message || 'Worker rejected the workbook.'));
    });
    child.once('error', (error) => finish(error));
    child.once('exit', (code) => {
      if (!settled) finish(new Error(`Import worker exited without a result (${code}).`));
    });
    child.send(message);
  });
}

(async () => {
  const inspected = await runWorker({ type: 'inspect-workbook', filePath: workbookPath });
  assert.strictEqual(inspected.result.candidates[0]?.sheetName, 'Sheet1');
  assert.deepStrictEqual(inspected.progress.map((entry) => entry.stageIndex), [1, 2, 3]);
  assert(inspected.progress.every((entry) => entry.stageCount === 3 && !Object.hasOwn(entry, 'progress')),
    'Workbook inspection stages should use honest indeterminate progress, not invented percentages.');

  const parsed = await runWorker({ type: 'parse-workbook', filePath: workbookPath, sheetName: 'Sheet1' });
  assert.strictEqual(parsed.result.worksheetRows.length, 1);
  assert.deepStrictEqual(parsed.progress.map((entry) => entry.stageIndex), [1, 2, 3, 4]);
  assert(parsed.progress.every((entry) => entry.stageCount === 4 && !Object.hasOwn(entry, 'progress')),
    'Worksheet parsing stages should use honest indeterminate progress.');

  let validationFailed = false;
  try { await runWorker({ type: 'parse-workbook', filePath: workbookPath, sheetName: 'Missing Sheet' }); }
  catch (_) { validationFailed = true; }
  assert(validationFailed, 'An invalid sheet selection must fail through the worker result path.');

  const dialogSource = fs.readFileSync(path.join(__dirname, '../src/renderer/shared/dialogs.js'), 'utf8');
  assert(dialogSource.includes('bar.style.width = hasProgress ? `${Math.max(0, Math.min(100, data.progress))}%` : "";'),
    'Indeterminate progress must not be overridden by an inline 0% width.');
  assert(dialogSource.includes('removeProgressListener();'), 'Progress IPC listeners must be removed when the overlay stops.');

  console.log('Workbook progress regression passed: inspection/parsing stages, indeterminate progress, invalid-sheet failure, and overlay listener cleanup.');
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
