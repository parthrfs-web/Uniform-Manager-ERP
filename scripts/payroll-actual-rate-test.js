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
        let db = await createDatabase(dir);
        const file = path.join(dir, 'fixture.xlsx');
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
            ['Emp Code', 'Name', 'Father Name', 'Unit', 'Godown', 'Month', 'Shoes 530', 'Shirt'],
            ['A001', 'First', 'Father', 'PETRONET', 'Store', 'Apr 2026', 3, 0],
            ['A002', 'Second', 'Father', 'PETRONET', 'Store', 'Apr 2026', 1, 1],
            ['A003', 'Legacy', 'Father', 'PETRONET', 'Store', 'Apr 2026', 1, 0],
            ['A002', 'Second', 'Father', 'SECOND-UNIT', 'Store', 'Apr 2026', 1, 0],
        ]), 'DISTRIBUTION');
        XLSX.writeFile(wb, file);
        importWorkbook(file, db);
        for (const item of ['Shoes 530', 'Shirt']) {
            db.upsertPolicy({ unit: 'PETRONET', item_name: item, yearly_entitlement: 0, item_cost: 0 });
            db.upsertAnnualPolicy({ item_name: item, financial_year: 2026, allowed_quantity: 0 });
        }
        for (const size of ['M', 'L']) db.upsertItem({ item_code: 'SHOE-' + size, item_name: 'Shoes 530', size, cost: 450 });
        db.recalculateReviews();
        const review = (code, item = 'Shoes 530', unit = 'PETRONET') => db.getReviewQueueStage2(code).find(row => row.item_name === item && row.unit === unit);
        const decide = (row, deduct, waive = 0, hold = 0) => db.updateReview({ id: row.id, status: 'Completed', approved_by: 'Test', reason: 'Fixture', quantity_decisions: { deduct, waive, hold } });
        const amount = (code, item = 'Shoes 530', unit = 'PETRONET') => db.getState().livePayrollRecords.find(row => row.employee_code === code && row.item_name === item && row.unit === unit && row.record_type === 'Deduct');
        const filters = { fy: 2026, month: 4 };
        const summary = () => db.getPayrollSummaryAnalytics(filters);
        const price = (item, actual_price) => assert.equal(db.saveActualItemPrices([{ item_name: item, actual_price }]).rejected, 0);
        const rate = (item, item_cost, unit = 'PETRONET') => db.upsertPolicy({ unit, item_name: item, yearly_entitlement: 0, item_cost });
        price('Shoes 530', 580);
        price('Shirt', 269);
        assert.throws(() => decide(review('A003'), 1), /positive Deduction Rate/);
        assert.equal(review('A003').remaining_qty, 1);
        assert.ok(db.getReviewQueueStage1().find(r => r.employee_code === 'A003').missing_rate_count);
        // Seed a historical zero snapshot using only this disposable test database.
        rate('Shoes 530', 1);
        decide(review('A003'), 1);
        const SQL = await require('sql.js')();
        const legacy = new SQL.Database(fs.readFileSync(db.dbPath));
        legacy.run("UPDATE salary_deductions SET amount = 0 WHERE employee_code = 'A003'");
        fs.writeFileSync(db.dbPath, Buffer.from(legacy.export()));
        legacy.close();
        db = await createDatabase(dir);
        assert.equal(amount('A003').amount, 0);
        rate('Shoes 530', 530);
        rate('Shirt', 250);
        const first = review('A001');
        assert.equal(first.live_rate, 530);
        // One item approved, one held, one waived, at rate 530.
        decide(first, 1, 1, 1);
        assert.equal(amount('A001').amount, 530);
        assert.equal(summary().rows.find(r => r.employee_code === 'A001').items['Shoes 530'], 1);
        rate('Shoes 530', 550);
        assert.equal(amount('A001').amount, 530);
        assert.equal(amount('A003').amount, 0);
        assert.equal(review('A002').live_rate, 550);
        // Newly deducted held quantity uses new deduction rate; old amount is retained.
        const held = review('A001').child_items.find(x => Number(x.held_quantity) > 0);
        rate('Shoes 530', 0);
        assert.throws(() => db.resolveHeldQuantity({ reviewId: first.id, itemId: held.id, quantity: 1, decision: 'Deduct', reason: 'Release', resolvedBy: 'Test' }), /positive Deduction Rate/);
        assert.equal(amount('A001').amount, 530);
        assert.equal(review('A001').child_items.find(x => x.id === held.id).held_quantity, 1);
        rate('Shoes 530', 550);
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
            module, Buffer
        });
        await module.exports.exportAnalyticsExcel(null, exportConfig);
        const rows = XLSX.utils.sheet_to_json(XLSX.readFile(output).Sheets['Deduction Summary'], { header: 1 });
        const headers = rows.find(r => r.includes('Total Deduction Amount (₹)'));
        const totalColumn = headers.indexOf('Total Deduction Amount (₹)');
        const headerIndex = rows.indexOf(headers);
        const shoesColumn = headers.indexOf('Shoes 530');
        const shirtColumn = headers.indexOf('Shirt');
        assert.equal(rows[headerIndex - 1][shoesColumn], 580);
        assert.equal(rows[headerIndex - 2][shoesColumn], 'Varies');
        assert.equal(rows[headerIndex - 2][shirtColumn], 250);
        assert.equal(rows[headerIndex - 3][shoesColumn], 0);
        assert.equal(rows.find(r => r[1] === 'A001')[headers.indexOf('Father Name')], 'Father');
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
        // All five report modes agree with approved payroll, not the current valuation.
        const detailed = db.getDetailedDeductionReport({ financialYear: 2026, distributionMonth: 4 });
        assert.equal(detailed.totalAmount, 1880);
        assert.equal(detailed.rows.find(r => r.employee_code === 'A001').total, 1080);
        assert.equal(detailed.rows.find(r => r.employee_code === 'A002').total, 800);
        assert.equal(detailed.rows.find(r => r.employee_code === 'A003').total, 0);
        assert.equal(detailed.itemInfo.find(r => r.item === 'Shoes 530').deduction_rate, 'Varies');
        assert.equal(detailed.itemInfo.find(r => r.item === 'Shoes 530').actual_rate, '580');
        const reports = [
            ['monthly', db.getMonthlyAnalytics(filters), filters, 1880, 7],
            ['yearly', db.getYearlyAnalytics({ fy: 2026 }), { fy: 2026 }, 1880, 7],
            ['unit', db.getUnitWiseAnalytics({ ...filters, unit: 'PETRONET' }), { ...filters, unit: 'PETRONET' }, 1880, 6],
            ['item', db.getItemWiseAnalytics({ ...filters, item: 'Shoes 530' }), { ...filters, item: 'Shoes 530' }, 1630, 6],
            ['employee', db.getEmployeeWiseAnalytics({ ...filters, employee: 'A001' }), { ...filters, employee: 'A001' }, 1080, 3],
        ];
        let pdfConfig;
        context.document.getElementById = () => null;
        context.window.uniformManager.exportDecisionRegisterPdf = async config => { pdfConfig = config; return { canceled: false }; };
        context.window.buildDetailedReportWorksheet = require('../src/renderer/analytics/detailedReportFormat');
        for (const [type, report, scope, expected, expectedQty] of reports) {
            assert.equal(report.summary.total_recovery_amount, expected, type);
            assert.equal(report.summary.total_quantity_issued, expectedQty, type);
            assert.equal(report.table.reduce((sum, row) => sum + row.quantity, 0), expectedQty, type);
            assert.equal(report.table.reduce((sum, row) => sum + row.deduction_amount, 0), expected, type);
            assert.equal(report.decisionRegister.reduce((sum, row) => sum + row.deduction_amount, 0), expected, type);
            context.testReport = report; context.testScope = scope; context.testType = type;
            vm.runInContext('AnalyticsState[testType] = testReport; AnalyticsState.filters[testType] = testScope; updateDecisionRegister(testType)', context);
            for (const handler of handlers) await handler({ target: { id: 'btn_export_analytics_' + type }, preventDefault() {} });
            outputPath = path.join(dir, type + '-analytics.xlsx');
            await module.exports.exportAnalyticsExcel(null, exportConfig);
            const standardRows = XLSX.utils.sheet_to_json(XLSX.readFile(outputPath).Sheets['Analytics Data'], { header: 1 });
            const head = standardRows.findIndex(r => r.includes('Approved Deduction'));
            assert.notEqual(head, -1);
            const col = standardRows[head].indexOf('Approved Deduction');
            assert.equal(standardRows.slice(head + 1).reduce((sum, r) => sum + Number(r[col] || 0), 0), expected);
            for (const handler of handlers) await handler({ target: { id: 'btn_export_dr_' + type + '_excel' }, preventDefault() {} });
            outputPath = path.join(dir, type + '-decision.xlsx');
            await module.exports.exportAnalyticsExcel(null, exportConfig);
            const ledgerRows = XLSX.utils.sheet_to_json(XLSX.readFile(outputPath).Sheets['Decision Register'], { header: 1 });
            const ledgerHeader = ledgerRows.findIndex(r => r.includes('Deduction Amount'));
            const ledgerCol = ledgerRows[ledgerHeader].indexOf('Deduction Amount');
            assert.equal(ledgerRows.slice(ledgerHeader + 1).reduce((sum, r) => sum + Number(r[ledgerCol] || 0), 0), expected);
            for (const handler of handlers) await handler({ target: { id: 'btn_export_dr_' + type + '_pdf' }, preventDefault() {} });
            outputPath = path.join(dir, type + '-decision.pdf');
            await module.exports.exportDecisionRegisterPdf(null, pdfConfig);
            assert.ok(fs.readFileSync(outputPath, 'utf8').includes('Rs. ' + expected.toFixed(2)));
        }
        assert.equal(reports[0][1].summary.total_distribution_cost, 3749);
        assert.equal(reports[0][1].summary.total_transactions, 5);
        assert.equal(db.getMonthlyAnalytics({ ...filters, decisionStatus: 'Waive' }).summary.total_recovery_amount, 0);
        assert.equal(db.getMonthlyAnalytics({ fy: 2026, month: 5 }).summary.total_recovery_amount, 0);
        context.detailData = detailed;
        vm.runInContext('AnalyticsState.detailed_report = detailData', context);
        for (const handler of handlers) await handler({ target: { id: 'btn_export_analytics_detailed_report' }, preventDefault() {} });
        outputPath = path.join(dir, 'detailed.xlsx');
        await module.exports.exportAnalyticsExcel(null, exportConfig);
        const detailRows = XLSX.utils.sheet_to_json(XLSX.readFile(outputPath).Sheets['Detailed Report'], { header: 1 });
        const detailHeader = detailRows.findIndex(r => r.includes('Total') && r.includes('Code'));
        const detailColumn = detailRows[detailHeader].indexOf('Total');
        assert.equal(detailRows.slice(detailHeader + 1).reduce((sum, r) => sum + Number(r[detailColumn] || 0), 0), 1880);
        console.log('PASS: all five reports, exact approved amounts, detailed report, current issue value, unique quantities, Excel and PDF exports.');

        assert.throws(() => decide(review('A002', 'Shoes 530', 'SECOND-UNIT'), 1), /positive Deduction Rate/);
        rate('Shoes 530', 300, 'SECOND-UNIT');
        decide(review('A002', 'Shoes 530', 'SECOND-UNIT'), 1);
        const separated = summary().rows.filter(r => r.employee_code === 'A002');
        assert.equal(separated.length, 2);
        assert.equal(separated.find(r => r.unit === 'SECOND-UNIT').total_amount, 300);
        assert.equal(separated.find(r => r.unit === 'PETRONET').total_amount, 800);
        const reopened = await createDatabase(dir);
        assert.equal(reopened.getPayrollSummaryAnalytics(filters).rows.find(r => r.employee_code === 'A001').total_amount, 1080);
        // Multiple underlying issue periods can share one review-level saved amount.
        const multiDir = path.join(dir, 'multi-issue');
        fs.mkdirSync(multiDir);
        const multiDb = await createDatabase(multiDir);
        const multiFile = path.join(multiDir, 'fixture.xlsx');
        const multiWb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(multiWb, XLSX.utils.aoa_to_sheet([
            ['Emp Code', 'Name', 'Father Name', 'Unit', 'Godown', 'Month', 'Shoes 530'],
            ['M001', 'Multi', 'Father', 'PETRONET', 'Store', 'Apr 2026', 1],
            ['M001', 'Multi', 'Father', 'PETRONET', 'Store', 'May 2026', 1]
        ]), 'DISTRIBUTION');
        XLSX.writeFile(multiWb, multiFile);
        importWorkbook(multiFile, multiDb);
        multiDb.upsertPolicy({ unit: 'PETRONET', item_name: 'Shoes 530', yearly_entitlement: 0, item_cost: 0 });
        multiDb.upsertAnnualPolicy({ item_name: 'Shoes 530', financial_year: 2026, allowed_quantity: 0 });
        multiDb.recalculateReviews();
        multiDb.upsertPolicy({ unit: 'PETRONET', item_name: 'Shoes 530', yearly_entitlement: 0, item_cost: 100.01 });
        const multi = multiDb.getReviewQueueStage2('M001').find(r => r.item_name === 'Shoes 530');
        assert.equal(multi.child_items.length, 2);
        multiDb.updateReview({ id: multi.id, status: 'Completed', approved_by: 'Test', reason: 'Multi issue fixture', quantity_decisions: { deduct: 1, waive: 0, hold: 1 } });
        multiDb.upsertPolicy({ unit: 'PETRONET', item_name: 'Shoes 530', yearly_entitlement: 0, item_cost: 100.02 });
        const multiHeld = multiDb.getReviewQueueStage2('M001').find(r => r.id === multi.id).child_items.find(r => Number(r.held_quantity) > 0);
        multiDb.resolveHeldQuantity({ reviewId: multi.id, itemId: multiHeld.id, quantity: 1, decision: 'Deduct', reason: 'Release', resolvedBy: 'Test' });
        const multiDetail = multiDb.getDetailedDeductionReport({ financialYear: 2026 });
        assert.equal(multiDetail.rows.length, 2);
        assert.equal(multiDetail.totalAmount, 200.03);
        assert.equal(Number(multiDb.getState().correctionCentreRecords.filter(r => r.record_type === 'Deduct').reduce((sum, r) => sum + r.amount, 0).toFixed(2)), 200.03);
        assert.equal(multiDb.getYearlyAnalytics({ fy: 2026 }).summary.total_recovery_amount, 200.03);
        assert.equal(multiDb.getDetailedDeductionReport({ financialYear: 2026, distributionMonth: 4 }).totalAmount
            + multiDb.getDetailedDeductionReport({ financialYear: 2026, distributionMonth: 5 }).totalAmount, 200.03);
        console.log('PASS: multi-issue review allocates saved amount exactly across distribution periods.');
        console.log('PASS: distinct deduction/actual rates, rate updates, historical snapshots, partial/held approvals, duplicate inventory, month filters, register/summary/archive/Excel, restart.');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
