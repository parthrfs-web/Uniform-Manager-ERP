const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { importWorkbook } = require('../src/main/import/smart-importer');

async function main() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-actual-rate-'));
    try {
        const db = await createDatabase(dir);
        const file = path.join(dir, 'fixture.xlsx');
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
            ['Emp Code', 'Name', 'Father Name', 'Unit', 'Godown', 'Month', 'Shoes 530', 'Shirt'],
            ['A001', 'First', 'Father', 'PETRONET', 'Store', 'Apr 2026', 3, 0],
            ['A002', 'Second', 'Father', 'PETRONET', 'Store', 'Apr 2026', 1, 1],
            ['A003', 'Legacy', 'Father', 'PETRONET', 'Store', 'Apr 2026', 1, 0],
        ]), 'DISTRIBUTION');
        XLSX.writeFile(wb, file);
        importWorkbook(file, db);
        for (const item of ['Shoes 530', 'Shirt']) {
            db.upsertPolicy({ unit: 'PETRONET', item_name: item, yearly_entitlement: 0, item_cost: 0 });
            db.upsertAnnualPolicy({ item_name: item, financial_year: 2026, allowed_quantity: 0 });
        }
        for (const size of ['M', 'L']) db.upsertItem({ item_code: 'SHOE-' + size, item_name: 'Shoes 530', size, cost: 450 });
        db.recalculateReviews();
        const review = (code, item = 'Shoes 530') => db.getReviewQueueStage2(code).find(row => row.item_name === item);
        const decide = (row, deduct, waive = 0, hold = 0) => db.updateReview({ id: row.id, status: 'Completed', approved_by: 'Test', reason: 'Fixture', quantity_decisions: { deduct, waive, hold } });
        const amount = (code, item = 'Shoes 530') => db.getState().livePayrollRecords.find(row => row.employee_code === code && row.item_name === item && row.record_type === 'Deduct');
        const filters = { fy: 2026, month: 4 };
        const summary = () => db.getPayrollSummaryAnalytics(filters);
        const price = (item, actual_price) => assert.equal(db.saveActualItemPrices([{ item_name: item, actual_price }]).rejected, 0);
        // A historical zero is preserved, not silently repriced.
        decide(review('A003'), 1);
        assert.equal(amount('A003').amount, 0);
        price('Shoes 530', 530);
        price('Shirt', 250);
        const first = review('A001');
        assert.equal(first.live_rate, 530);
        // One item approved, one held, one waived, at rate 530.
        decide(first, 1, 1, 1);
        assert.equal(amount('A001').amount, 530);
        assert.equal(summary().rows.find(r => r.employee_code === 'A001').items['Shoes 530'], 1);
        price('Shoes 530', 550);
        assert.equal(amount('A001').amount, 530);
        assert.equal(amount('A003').amount, 0);
        assert.equal(review('A002').live_rate, 550);
        // Newly deducted held quantity uses new actual price; old amount is retained.
        const held = review('A001').child_items.find(x => Number(x.held_quantity) > 0);
        db.resolveHeldQuantity({ reviewId: first.id, itemId: held.id, quantity: 1, decision: 'Deduct', reason: 'Release', resolvedBy: 'Test' });
        assert.equal(amount('A001').quantity, 2);
        assert.equal(amount('A001').amount, 1080);
        decide(review('A002'), 1);
        decide(review('A002', 'Shirt'), 1);
        assert.equal(amount('A002').amount, 550);
        assert.equal(amount('A002', 'Shirt').amount, 250);
        const data = summary();
        const row = code => data.rows.find(r => r.employee_code === code);
        assert.equal(row('A001').items['Shoes 530'], 2);
        assert.equal(row('A001').total_amount, 1080);
        assert.equal(row('A002').total_amount, 800);
        assert.equal(row('A003').total_amount, 0);
        assert.equal(data.items.filter(x => x === 'Shoes 530').length, 1);
        assert.equal(db.getPayrollSummaryAnalytics({ fy: 2026, month: 5 }).rows.length, 0);
        const archiveId = db.archiveCurrentPayrollRegister({ archive_name: 'Test' });
        const archived = db.getPayrollArchiveData(archiveId);
        assert.equal(archived.records.filter(r => r.record_type === 'Deduct').reduce((sum, r) => sum + r.amount, 0), 1880);
        // Run the actual renderer's Excel handler with a captured export config.
        const handlers = [];
        let exportConfig;
        const context = vm.createContext({
            document: { addEventListener(type, callback) { if (type === 'click') handlers.push(callback); } },
            window: { uniformManager: { async exportAnalyticsExcel(config) { exportConfig = config; return { canceled: false }; } } },
            showImportError(message) { throw new Error(message); }, data, filters
        });
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/analytics/analytics.js'), 'utf8'), context);
        vm.runInContext('AnalyticsState.payroll_summary = data; AnalyticsState.filters.payroll_summary = filters;', context);
        for (const handler of handlers) await handler({ target: { id: 'btn_export_analytics_payroll_summary' }, preventDefault() {} });
        assert.ok(exportConfig);
        // Exercise the real Excel writer, mocking only Electron's save dialog.
        const output = path.join(dir, 'summary.xlsx');
        let outputPath = output;
        const module = { exports: {} };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/main/services/export-engine.js'), 'utf8'), {
            require: name => name === 'electron' ? { dialog: { async showSaveDialog() { return { canceled: false, filePath: outputPath }; } } } : require(name),
            module
        });
        await module.exports.exportAnalyticsExcel(null, exportConfig);
        const rows = XLSX.utils.sheet_to_json(XLSX.readFile(output).Sheets['Deduction Summary'], { header: 1 });
        const headers = rows.find(r => r.includes('Total Deduction Amount (₹)'));
        const totalColumn = headers.indexOf('Total Deduction Amount (₹)');
        assert.equal(rows.find(r => r[1] === 'A001')[totalColumn], 1080);
        assert.equal(rows.find(r => r[1] === 'A002')[totalColumn], 800);
        assert.equal(rows.find(r => r[1] === 'A003')[totalColumn], 0);
        let registerConfig;
        const registerContext = vm.createContext({
            document: { getElementById() { return null; }, addEventListener() {} },
            window: { uniformManager: { async exportExcel(config) { registerConfig = config; return { canceled: false }; } } },
            state: db.getState(), startProgress() {}, stopProgress() {}, toast() {},
            showImportError(message) { throw new Error(message); }
        });
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/payroll/payroll.js'), 'utf8'), registerContext);
        await vm.runInContext("triggerExcelExport('livePayroll')", registerContext);
        outputPath = path.join(dir, 'register.xlsx');
        await module.exports.exportToExcel(null, registerConfig);
        const registerRows = XLSX.utils.sheet_to_json(XLSX.readFile(outputPath).Sheets['Live Payroll Register'], { header: 1 });
        assert.equal(registerRows.filter(r => r[0] === 'Deduct').reduce((sum, r) => sum + r[6], 0), 1880);
        const reopened = await createDatabase(dir);
        assert.equal(reopened.getPayrollSummaryAnalytics(filters).rows.find(r => r.employee_code === 'A001').total_amount, 1080);
        console.log('PASS: actual rates, rate updates, historical snapshots, partial/held approvals, duplicate inventory, month filters, register/summary/archive/Excel, restart.');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
