(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.buildDetailedReportWorksheet = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function toExcelColumn(index) {
    let value = Number(index) + 1;
    let label = '';
    while (value > 0) {
      const remainder = (value - 1) % 26;
      label = String.fromCharCode(65 + remainder) + label;
      value = Math.floor((value - 1) / 26);
    }
    return label;
  }

  return function buildDetailedReportWorksheet(data) {
    const items = data.items || [];
    const headers = ['Sr', 'Sr. No. in their Reg.', 'Code', 'Name', 'Father', 'Unit', 'For Month of', 'Deducted in Month of', ...items, 'Total', 'REMARK'];
    const info = new Map((data.itemInfo || []).map((entry) => [entry.item, entry]));
    const makeMeta = (label, key) => {
      const row = Array(headers.length).fill('');
      row[7] = label;
      items.forEach((item, index) => { const value = info.get(item)?.[key] ?? 'N/A'; row[8 + index] = typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value; });
      return row;
    };
    const worksheetRows = [
      Array(headers.length).fill(''),
      makeMeta('Max Supplied p.a.', 'max_supplied_pa'),
      makeMeta('Deduction Rate', 'deduction_rate'),
      makeMeta('Actual Rate', 'actual_rate'),
      headers,
      ...(data.rows || []).map((row) => [row.sr, row.register_serial ?? 'N/A', row.employee_code, row.employee_name, row.father_name, row.unit, row.for_month, row.deduction_month_display || 'N/A', ...items.map((item) => Number(row.items[item] || 0)), row.total, row.remarks || '']),
    ];
    worksheetRows[2][3] = data.reportTitle || 'Detailed Deductions';
    return {
      headers,
      worksheetRows,
      columnWidths: [7, 16, 12, 28, 24, 18, 16, 19, ...items.map(() => 14), 16, 32],
      freezePane: { xSplit: 8, ySplit: 5 },
      merges: [{ startRow: 2, startCol: 3, endRow: 3, endCol: 3 }],
      autoFilter: `A5:${toExcelColumn(headers.length - 1)}${worksheetRows.length}`,
    };
  };
});
