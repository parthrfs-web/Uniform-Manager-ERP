const { fork } = require("child_process");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function createImportLogger(userDataPath) {
  const logDir = path.join(userDataPath, "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, "import-worker.log");
  return (record) => {
    try {
      fs.appendFileSync(logPath, `${JSON.stringify({ timestamp: new Date().toISOString(), ...record })}\n`, "utf8");
    } catch (_) { /* Diagnostics must never prevent an import from settling. */ }
  };
}

function runImportWorker(message, options = {}) {
  const { workerPath, userDataPath, timeoutMs = 900000, onProgress = null, spawn = fork } = options;
  const operationId = crypto.randomUUID();
  const log = createImportLogger(userDataPath);
  let fileSize = null;
  try { fileSize = fs.statSync(message.filePath).size; } catch (_) { /* Worker reports missing/unreadable file. */ }
  const operationType = message.type || "unknown";
  const stage = (name, details = {}) => log({ operationId, workerPid: worker?.pid || null, operationType, fileSize, stage: name, ...details });
  const senderDestroyed = () => Boolean(options.isSenderDestroyed?.());

  let worker;
  try {
    stage("worker-starting");
    worker = spawn(workerPath, [], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
  } catch (error) {
    log({ operationId, operationType, fileSize, stage: "worker-start-failed", error: error.message, stack: error.stack });
    return Promise.reject(error);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeout;
    let windowPoll;
    const onStdout = (chunk) => log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "worker-stdout", output: String(chunk).slice(0, 4000) });
    const onStderr = (chunk) => log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "worker-stderr", output: String(chunk).slice(0, 4000) });
    const detach = () => {
      clearTimeout(timeout);
      clearInterval(windowPoll);
      worker.removeListener("message", onMessage);
      worker.removeListener("error", onError);
      worker.removeListener("exit", onExit);
      worker.removeListener("disconnect", onDisconnect);
      worker.stdout?.removeListener("data", onStdout);
      worker.stderr?.removeListener("data", onStderr);
    };
    const finish = (error, value, terminate) => {
      if (settled) return;
      settled = true;
      detach();
      if (error) reject(error); else resolve(value);
      if (terminate && worker.exitCode === null && worker.signalCode === null) {
        try { worker.kill(); } catch (_) { /* Process may have exited between state check and kill. */ }
      }
    };
    const onMessage = (msg) => {
      if (settled) return;
      if (msg?.type === "progress") {
        const data = msg.data || {};
        stage("stage-started", { currentStage: data.stage || "unknown", stageIndex: data.stageIndex, stageCount: data.stageCount });
        try { onProgress?.(data); } catch (_) { /* UI notification failure cannot strand the worker. */ }
        return;
      }
      if (msg?.ok) {
        stage("worker-response-received", { response: "success" });
        // Each request owns a one-shot worker. The complete result has arrived,
        // so terminate it just as we do on failure instead of leaving IPC open.
        finish(null, msg.parsed || msg.inspection || {}, true);
      } else {
        const error = new Error(msg?.error?.message || "Import worker failed.");
        error.stack = msg?.error?.stack || error.stack;
        log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "worker-error-response", error: error.message, stack: error.stack });
        finish(error, null, true);
      }
    };
    const onError = (error) => {
      log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "worker-error", error: error.message, stack: error.stack });
      finish(error, null, true);
    };
    const onDisconnect = () => {
      log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "ipc-disconnected" });
      finish(new Error("Import worker IPC connection was lost."), null, true);
    };
    const onExit = (code, signal) => {
      log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "worker-exit", code, signal });
      if (!settled) finish(new Error(`Import worker exited before returning a result (code ${code ?? "unknown"}, signal ${signal || "none"}).`), null, false);
    };
    worker.on("message", onMessage);
    worker.on("error", onError);
    worker.on("exit", onExit);
    worker.on("disconnect", onDisconnect);
    worker.stdout?.on("data", onStdout);
    worker.stderr?.on("data", onStderr);
    windowPoll = setInterval(() => {
      if (!senderDestroyed()) return;
      log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "window-closed" });
      finish(new Error("Import cancelled because the application window was closed."), null, true);
    }, 500);
    timeout = setTimeout(() => {
      const error = new Error("Workbook import timed out after 15 minutes. The worker was stopped. Check the workbook and try again. Diagnostic log: userData/logs/import-worker.log");
      log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "timeout", error: error.message });
      finish(error, null, true);
    }, timeoutMs);
    stage("request-sending");
    try {
      worker.send({ ...message, operationId }, (error) => {
        if (error) {
          log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "send-failed", error: error.message, stack: error.stack });
          finish(error, null, true);
        } else stage("request-sent");
      });
    } catch (error) {
      log({ operationId, workerPid: worker.pid, operationType, fileSize, stage: "send-threw", error: error.message, stack: error.stack });
      finish(error, null, true);
    }
  });
}

module.exports = { runImportWorker, createImportLogger };
