const assert = require('assert');
const { ImportPreviewSession } = require('../src/main/import/preview-session');

function requestFor(preview) {
  return {
    previewId: preview.previewId,
    summary: {
      filePath: preview.summary.filePath,
      selectedSheet: preview.summary.selectedSheet,
    },
  };
}

const session = new ImportPreviewSession();
const firstGeneration = session.begin();
const first = session.publish(firstGeneration, {
  summary: { filePath: 'workbook-a.xlsx', selectedSheet: 'SheetA' },
});
assert.strictEqual(session.require(requestFor(first)).summary.filePath, 'workbook-a.xlsx');

const secondGeneration = session.begin(); // Selecting a different workbook invalidates the old preview.
assert.throws(() => session.require(requestFor(first)), /stale|no longer matches/);
assert.throws(() => session.publish(firstGeneration, { summary: { filePath: 'workbook-a.xlsx', selectedSheet: 'SheetA' } }), /superseded/);
const second = session.publish(secondGeneration, {
  summary: { filePath: 'workbook-b.xlsx', selectedSheet: 'Distribution' },
});
assert.strictEqual(session.require(requestFor(second)).summary.filePath, 'workbook-b.xlsx');
assert.throws(() => session.require({ ...requestFor(second), summary: { filePath: 'workbook-a.xlsx', selectedSheet: 'SheetA' } }), /stale|no longer matches/);

session.invalidate(); // A canceled selection or failed preview cannot leave a committable cache.
assert.throws(() => session.require(requestFor(second)), /stale|no longer matches/);

const reopenedApplicationSession = new ImportPreviewSession();
assert.throws(() => reopenedApplicationSession.require(requestFor(second)), /stale|no longer matches/);

console.log('PASS: selecting another workbook, superseded preview completion, mismatched preview metadata, cancellation, and application restart all reject stale import previews.');
