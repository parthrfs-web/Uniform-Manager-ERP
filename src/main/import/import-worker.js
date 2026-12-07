const { inspectWorkbook, parseCandidate } = require("./smart-importer");

process.on("message", (message) => {
  if (!message || typeof message !== 'object') return;
  const safeSend = (payload) => {
    if (!process.connected) return false;
    try { process.send(payload, () => {}); return true; } catch (_) { return false; }
  };
  const reportProgress = (data) => safeSend({ type: "progress", data });

  try {
    if (message.type === "inspect-workbook") {
      const inspection = inspectWorkbook(message.filePath, reportProgress);
      
      // STRICT SHAPE ENFORCEMENT
      const safeInspection = inspection || {};
      safeInspection.fileName = safeInspection.fileName || "";
      safeInspection.filePath = safeInspection.filePath || "";
      safeInspection.candidates = Array.isArray(safeInspection.candidates) ? safeInspection.candidates : [];

      safeSend({ ok: true, inspection: safeInspection });
      return;
    }

    if (message.type === "parse-workbook") {
      const parsed = parseCandidate(message.filePath, message.sheetName || null, reportProgress);
      
      // STRICT SHAPE ENFORCEMENT
      const safeParsed = parsed || {};
      safeParsed.summary = safeParsed.summary || {};
      safeParsed.worksheetRows = Array.isArray(safeParsed.worksheetRows) ? safeParsed.worksheetRows : [];
      safeParsed.employees = Array.isArray(safeParsed.employees) ? safeParsed.employees : [];
      safeParsed.reviews = Array.isArray(safeParsed.reviews) ? safeParsed.reviews : [];
      safeParsed.uniformIssues = Array.isArray(safeParsed.uniformIssues) ? safeParsed.uniformIssues : [];
      safeParsed.headerReport = safeParsed.headerReport || {};

      safeSend({ ok: true, parsed: safeParsed });
    }
  } catch (error) {
    safeSend({
      ok: false,
      error: {
        message: error.message || "Import failed.",
        stack: error.stack || "",
      },
    });
  }
});

process.on("disconnect", () => process.exit(0));
