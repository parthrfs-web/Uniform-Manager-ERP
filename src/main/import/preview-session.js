class ImportPreviewSession {
  constructor() {
    this.generation = 0;
    this.current = null;
  }

  invalidate() {
    this.generation += 1;
    this.current = null;
    return this.generation;
  }

  begin() {
    return this.invalidate();
  }

  publish(generation, data) {
    if (generation !== this.generation) {
      throw new Error("This import preview was superseded. Select and preview the workbook again.");
    }
    this.current = { ...data, previewId: String(generation) };
    return this.current;
  }

  require(request = {}) {
    const preview = this.current;
    if (!preview || request.previewId !== preview.previewId
        || request.summary?.filePath !== preview.summary?.filePath
        || request.summary?.selectedSheet !== preview.summary?.selectedSheet) {
      throw new Error("The displayed import preview is stale or no longer matches the selected workbook. Please preview it again.");
    }
    return preview;
  }
}

module.exports = { ImportPreviewSession };
