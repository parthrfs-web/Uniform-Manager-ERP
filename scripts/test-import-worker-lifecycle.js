const assert = require("assert");
const { EventEmitter } = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fork } = require("child_process");
const XLSX = require("xlsx");
const { runImportWorker } = require("../src/main/import/worker-runner");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "uniform-worker-lifecycle-"));
const userDataPath = path.join(tempDir, "user-data");
const workerPath = path.join(__dirname, "../src/main/import/import-worker.js");
const workbookPath = path.join(tempDir, "fixture.xlsx");
const corruptPath = path.join(tempDir, "corrupt.xlsx");
fs.writeFileSync(corruptPath, Buffer.from("not an excel workbook\u0000\u0001\u0002"));
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
  ["Employee Code", "Employee Name", "Father Name", "Unit", "Godown", "Month", "Shirt"],
  ["LIFE-1", "Lifecycle Fixture", "Parent", "Unit A", "Store", "Apr 2025", 1],
]), "Sheet1");
XLSX.writeFile(wb, workbookPath);

async function runReal(message, options = {}) {
  let worker;
  let closed;
  let timer;
  try {
    return await runImportWorker(message, {
      workerPath, userDataPath, timeoutMs: 5000, ...options,
      spawn(...args) {
        worker = fork(...args);
        closed = new Promise((resolve) => worker.once("close", () => resolve(true)));
        return worker;
      },
    });
  } finally {
    if (worker) {
      try {
        const exited = await Promise.race([
          closed,
          new Promise((resolve) => { timer = setTimeout(() => resolve(false), 5000); }),
        ]);
        assert.strictEqual(exited, true, `${message.type}: real worker must exit after settling`);
      } finally {
        clearTimeout(timer);
        // Do not leave an orphan when this regression fails against older code.
        if (worker.exitCode === null && worker.signalCode === null) worker.kill();
      }
    }
  }
}

class FakeWorker extends EventEmitter {
  constructor(mode) {
    super(); this.mode = mode; this.pid = 4242; this.exitCode = null; this.signalCode = null;
    this.killed = false; this.stdout = new EventEmitter(); this.stderr = new EventEmitter(); this.listenerBaseline = 0;
  }
  send(_msg, callback) {
    if (this.mode === "sendfail") return callback(new Error("send failed"));
    if (this.mode === "sendthrow") throw new Error("send threw");
    if (this.mode === "crash") return setImmediate(() => this.emit("error", new Error("crashed")));
    if (this.mode === "exit") return setImmediate(() => this.emit("exit", 17, null));
    if (this.mode === "disconnect") return setImmediate(() => this.emit("disconnect"));
    if (this.mode === "success") return setImmediate(() => { this.emit("message", { type: "progress", data: { stage: "fixture", stageIndex: 1, stageCount: 1 } }); this.emit("message", { ok: true, inspection: { candidates: [] } }); this.emit("message", { ok: true, inspection: {} }); });
    callback?.(null);
  }
  kill() { this.killed = true; this.signalCode = "SIGTERM"; return true; }
}

async function rejectsWith(promise, text) {
  await assert.rejects(promise, (error) => error.message.includes(text));
}

(async () => {
  const progress = [];
  const inspection = await runReal({ type: "inspect-workbook", filePath: workbookPath }, { onProgress: (event) => progress.push(event) });
  assert.strictEqual(inspection.candidates[0].sheetName, "Sheet1");
  assert(progress.some((event) => event.stageIndex === 1));
  const parsed = await runReal({ type: "parse-workbook", filePath: workbookPath, sheetName: "Sheet1" });
  assert.strictEqual(parsed.worksheetRows.length, 1);
  await rejectsWith(runReal({ type: "inspect-workbook", filePath: path.join(tempDir, "missing.xlsx") }), "ENOENT");
  await rejectsWith(runReal({ type: "parse-workbook", filePath: corruptPath, sheetName: "Missing" }), "does not look like");
  await rejectsWith(runReal({ type: "parse-workbook", filePath: workbookPath, sheetName: "Missing" }), "does not look like");

  for (const mode of ["sendfail", "sendthrow", "crash", "exit", "disconnect"]) {
    const worker = new FakeWorker(mode);
    await rejectsWith(runImportWorker({ type: "inspect-workbook", filePath: workbookPath }, { workerPath, userDataPath, spawn: () => worker, timeoutMs: 200 }), mode === "exit" ? "exited" : mode === "disconnect" ? "IPC" : mode === "crash" ? "crashed" : "send");
    assert.strictEqual(worker.listenerCount("message"), 0, `${mode}: message listener cleaned`);
    if (mode !== "exit") assert.strictEqual(worker.killed, true, `${mode}: failed worker terminated`);
  }

  const successfulWorker = new FakeWorker("success");
  const successfulResult = await runImportWorker({ type: "inspect-workbook", filePath: workbookPath }, {
    workerPath, userDataPath, spawn: () => successfulWorker, timeoutMs: 200,
  });
  assert.deepStrictEqual(successfulResult, { candidates: [] }, "first successful response wins");
  assert.strictEqual(successfulWorker.killed, true, "successful worker terminated");
  assert.strictEqual(successfulWorker.listenerCount("message"), 0, "successful worker listener cleaned");

  let stalled;
  await rejectsWith(runImportWorker({ type: "inspect-workbook", filePath: workbookPath }, { workerPath, userDataPath, spawn: () => (stalled = new FakeWorker("stall")), timeoutMs: 35 }), "timed out");
  assert.strictEqual(stalled.killed, true, "timeout terminates stalled worker");
  const afterFailure = await runReal({ type: "inspect-workbook", filePath: workbookPath });
  assert.strictEqual(afterFailure.candidates[0].sheetName, "Sheet1", "successful import follows failed operation");

  // Repeated and overlapping requests must each terminate their own process.
  for (let i = 0; i < 3; i++) {
    const [inspected, parsedAgain] = await Promise.all([
      runReal({ type: "inspect-workbook", filePath: workbookPath }),
      runReal({ type: "parse-workbook", filePath: workbookPath, sheetName: "Sheet1" }),
    ]);
    assert.strictEqual(inspected.candidates[0].sheetName, "Sheet1");
    assert.strictEqual(parsedAgain.worksheetRows.length, 1);
  }

  const log = fs.readFileSync(path.join(userDataPath, "logs", "import-worker.log"), "utf8");
  assert(log.includes('"stage":"timeout"'));
  assert(log.includes('"stage":"worker-response-received"'));
  assert(!log.includes("Lifecycle Fixture"), "logs must not include workbook employee content");
  console.log("Worker lifecycle regressions passed: inspection, parsing, invalid/corrupt/missing workbooks, startup/send failure, crash, unexpected exit, IPC disconnect, timeout termination, cleanup, progress, duplicate response guard, successful retry, and real worker shutdown after repeated and overlapping operations.");
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
