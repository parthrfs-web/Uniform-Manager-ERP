const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { importWorkbook } = require('../src/main/import/smart-importer');
const { applyBulkPolicyChange } = require('../src/main/services/review-queue-updates');

async function main() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniform-approval-feedback-'));
    try {
        const db = await createDatabase(dir);
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
            ['Emp Code', 'Name', 'Father Name', 'Unit', 'Godown', 'Month', 'Shoes 530'],
            ['TEST001', 'Synthetic Employee', 'Synthetic Parent', 'AMNS-PORT', 'Store', 'Apr 2026', 1],
            ['TEST001', 'Synthetic Employee', 'Synthetic Parent', 'L&T', 'Store', 'Apr 2026', 1],
            ['TEST002', 'Synthetic Other', 'Synthetic Parent', 'NO-RATE-A', 'Store', 'Apr 2026', 1],
            ['TEST002', 'Synthetic Other', 'Synthetic Parent', 'NO-RATE-B', 'Store', 'Apr 2026', 1],
            ['TEST003', 'Synthetic Split', 'Synthetic Parent', 'SPLIT', 'Store', 'Apr 2026', 3],
            ['TEST004', 'Synthetic Refresh', 'Synthetic Parent', 'AMNS-PORT', 'Store', 'Apr 2026', 1],
            ['TEST005', 'Synthetic Multi-Year', 'Synthetic Parent', 'OLD-UNIT', 'Store', 'Apr 2025', 1],
            ['TEST005', 'Synthetic Multi-Year', 'Synthetic Parent', 'OLD-UNIT', 'Store', 'May 2025', 1],
            ['TEST005', 'Synthetic Multi-Year', 'Synthetic Parent', 'OLD-UNIT', 'Store', 'Apr 2026', 1],
        ]), 'DISTRIBUTION');
        const fixture = path.join(dir, 'fixture.xlsx');
        XLSX.writeFile(book, fixture);
        importWorkbook(fixture, db);
        db.upsertAnnualPolicy({ item_name: 'Shoes 530', financial_year: 2026, allowed_quantity: 0 });
        assert.equal(db.saveActualItemPrices([{ item_name: 'Shoes 530', actual_price: 530 }]).rejected, 0);
        const setRate = (unit, item_cost) => db.upsertPolicy({ unit, item_name: 'Shoes 530', yearly_entitlement: 0, item_cost });
        setRate('L&T', 0); // explicit zero; AMNS-PORT starts with no policy
        db.recalculateReviews();

        const nodes = new Map();
        const node = id => {
            if (!nodes.has(id)) {
                const classes = new Set();
                nodes.set(id, {
                    id, textContent: '', innerHTML: '', value: /^group_(deduct|waive|hold)_/.test(id) ? '0' : '',
                    style: {}, dataset: {}, hidden: true, disabled: false, open: false, attributes: {},
                    addEventListener() {},
                    setAttribute(name, value) { this.attributes[name] = value; },
                    focus() { this.focused = true; },
                    showModal() { this.open = true; },
                    close() { this.open = false; },
                    classList: {
                        contains: name => classes.has(name),
                        add: name => classes.add(name),
                        remove: name => classes.delete(name),
                    },
                });
            }
            return nodes.get(id);
        };
        const controls = ['indRevApprovedBy', 'indRevGeneralReason', 'indRevSaveBtn', 'testQuickButton', 'testCloseButton'].map(node);
        let calls = 0;
        let rateCalls = 0;
        let waitBeforeCommit;
        let failRefresh = false;
        const api = {
            getReviewQueueStage1: async () => db.getReviewQueueStage1(),
            getReviewQueueStage2: async code => db.getReviewQueueStage2(code),
            getState: async () => {
                if (failRefresh) throw new Error('Synthetic refresh failure');
                return db.getState();
            },
            bulkUpdatePolicy: async payload => {
                rateCalls++;
                return applyBulkPolicyChange(db, payload, null);
            },
            updateReview: async payload => {
                calls++;
                if (waitBeforeCommit) await waitBeforeCommit;
                db.updateReview(payload);
                return db.getState();
            },
        };
        const ctx = vm.createContext({
            window: { uniformManager: api, addEventListener() {} },
            document: {
                getElementById: node,
                querySelectorAll: selector => selector.startsWith('#individualReviewModal') ? controls
                    : selector.startsWith('#indRevTransactions') ? [node('testQuickButton'), node('indRevSaveBtn')] : [],
                addEventListener() {},
            },
            showImportError: message => { throw new Error('Unexpected Dashboard navigation: ' + message); },
            toast() {},
        });
        const run = source => vm.runInContext(source, ctx);
        for (const file of ['renderer.js', 'shared/utils.js', 'reviews/reviewQueue.js']) {
            run(fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8'));
        }
        run('let reviewNowTarget = null');
        const open = async code => {
            ctx.emp = db.getReviewQueueStage1().find(row => row.employee_code === code);
            assert.ok(ctx.emp, code);
            await run('loadReviewStage2(emp)');
            const rows = db.getReviewQueueStage2(code).filter(row => row.remaining_qty > 0);
            ctx.window.openItemReviewModal(...rows.map(row => row.id));
            node('indRevApprovedBy').value = 'Test Admin';
            node('indRevGeneralReason').value = 'Synthetic approval';
            return rows;
        };
        const modalOpen = () => node('individualReviewModal').classList.contains('show');
        const errorText = () => node('indRevError').textContent;
        const approve = (row, action) => ctx.window.saveItemReviewDecision(row.id, action);
        const pending = row => db.getReviewQueueStage2(row.employee_code).find(r => r.id === row.id).remaining_qty;
        const recoveries = code => db.getState().livePayrollRecords.filter(r => r.employee_code === code && r.record_type === 'Deduct');

        let rows = await open('TEST001');
        const initialCards = node('reviewStage2Cards').innerHTML;
        assert.match(initialCards, /2 pending/);
        assert.match(initialCards, /review-notice--error[^>]*>.*Deduction rate missing or zero/);
        assert.match(initialCards, /2 of 2 pending reviews need a rate/);
        assert.match(initialCards, /Open Review to set rates/);
        assert.doesNotMatch(initialCards, /Rates configured/);
        run('renderReviewStage1Rows([emp])');
        assert.match(node('reviewStage1Rows').innerHTML, /review-status-label--error/);
        assert.match(node('reviewStage1Rows').innerHTML, /2 missing or zero rates/);
        assert.match(node('reviewStage1Rows').innerHTML, /Partial estimate/);
        assert.match(node('reviewStage1Rows').innerHTML, /aria-label="Review employee TEST001">Review<\/button>/);
        run('renderReviewStage1Rows([])');
        assert.match(node('reviewStage1Rows').innerHTML, /colspan="7"/);
        assert.match(initialCards, /openItemReviewModal/);
        assert.doesNotMatch(initialCards, /Employee:|Recovery:|Pending Reviews:/);
        assert.equal(node('stg2RateNote').hidden, false);
        assert.match(node('stg2RateNoteText').textContent, /₹0\.00 includes configured rates only.*excludes 2 pending reviews/);
        assert.equal(node('sumAmtPending').textContent, '₹0.00');
        let amns = rows.find(r => r.unit === 'AMNS-PORT');
        let lt = rows.find(r => r.unit === 'L&T');
        const reviewMarkup = () => node('indRevTransactions').innerHTML;
        const quickButton = (row, action) => reviewMarkup().match(new RegExp('<button[^>]*onclick="saveItemReviewDecision\\(' + row.id + ", '" + action + "'\\)" + '"[^>]*>'))?.[0];
        assert.match(reviewMarkup(), /review-notice--error[^>]*>.*Rate missing/);
        assert.match(reviewMarkup(), /class="review-rate-setup" hidden/);
        assert.match(reviewMarkup(), /Rate missing<\/strong>\s*<button[^>]*>Set Rate<\/button><\/div>/);
        assert.match(reviewMarkup(), /<details class="review-remarks-details"><summary>Add remarks \(optional\)<\/summary>/);
        assert.match(reviewMarkup(), />No Deduction \(Waive\)<\/button>/);
        assert.match(reviewMarkup(), />Decide Later \(Hold\)<\/button>/);
        assert.match(reviewMarkup(), /aria-expanded="false" aria-controls="group_rate_setup_/);
        assert.equal(node('indRevPendingCount').textContent, '2 items pending');
        assert.equal(node('indRevPreviewStrip').hidden, true);
        assert.doesNotMatch(reviewMarkup(), /<div><strong>(?:AMNS-PORT|L&amp;T) — Shoes 530/);
        assert.equal((reviewMarkup().match(/class="panel flush review-unit-card"/g) || []).length, 2);
        for (const row of rows) {
            assert.match(quickButton(row, 'Deduct'), / disabled /);
            assert.doesNotMatch(quickButton(row, 'Waive'), /disabled/);
            assert.doesNotMatch(quickButton(row, 'Hold'), /disabled/);
            assert.ok(reviewMarkup().indexOf('id="group_remarks_' + row.id + '"') < reviewMarkup().indexOf('id="group_quick_' + row.id + '"'), 'remarks must precede immediate actions');
        }
        assert.doesNotMatch(reviewMarkup(), /Distribution details|Original Excess|Assigned Excess/);
        const auditMarkup = () => node('indRevAllocationDetails').innerHTML;
        assert.equal(node('indRevAllocationDetails').hidden, false);
        assert.match(auditMarkup(), /Review Allocation Details/);
        assert.match(auditMarkup(), /AMNS-PORT — Shoes 530/);
        assert.match(auditMarkup(), /L&amp;T — Shoes 530/);
        assert.match(auditMarkup(), /Issued under rule: <strong>2<\/strong>/);
        assert.match(auditMarkup(), /Original Excess<\/th><th>Assigned Excess/);
        assert.match(auditMarkup(), /<th>Deducted<\/th><th>Waived<\/th><th>Held<\/th><th>Still to Decide/);
        assert.match(auditMarkup(), /Apr 2026 · AMNS-PORT/);
        assert.match(reviewMarkup(), /Applies to this item and unit for all employees/);
        assert.equal(node('reviewHistoryDialog').open, false);
        ctx.window.openReviewHistory();
        assert.equal(node('reviewHistoryDialog').open, true);
        assert.equal(node('indRevHistorySubtitle').textContent, node('indRevSubtitle').textContent);
        ctx.window.closeReviewHistory();
        assert.equal(node('reviewHistoryDialog').open, false);
        assert.ok(modalOpen(), 'returning from history must preserve the approval session');
        assert.equal(node('indRevApprovedBy').value, 'Test Admin');
        assert.equal(calls, 0);
        assert.equal(rateCalls, 0);
        assert.equal(node('indRevPreviewTitle').textContent, 'Unsaved split preview');
        assert.equal(node('indRevSaveBtn').style.display, 'none', 'grouped reviews must not show a no-op finalize button');
        assert.match(node('indRevSaveMsg').textContent, /saves immediately/);
        await approve(amns, 'Deduct');
        assert.equal(calls, 0, 'known missing rate must not submit');
        assert.equal(node('indRevError').hidden, false);
        assert.match(errorText(), /AMNS-PORT/);
        assert.ok(modalOpen());
        await approve(lt, 'Deduct');
        assert.match(errorText(), /L&T/);
        assert.equal(pending(amns), 1);
        assert.equal(pending(lt), 1);
        assert.equal(recoveries('TEST001').length, 0);

        // Same scenario as the client: positive rate configured for one unit,
        // then a stale UI rate rejected by the real backend. Error is visible.
        assert.match(node('indRevTransactions').innerHTML, /Save Deduction Rate/);
        assert.match(node('indRevTransactions').innerHTML, /New unit allowed quantity/);
        ctx.window.toggleReviewRateSetup(amns.id, true);
        assert.equal(node('group_rate_setup_' + amns.id).hidden, false);
        assert.equal(node('group_rate_toggle_' + amns.id).attributes['aria-expanded'], 'true');
        assert.equal(node('group_rate_setup_' + lt.id).hidden, true);
        node('group_rate_' + amns.id).value = '100';
        node('group_policy_qty_' + amns.id).value = '2';
        ctx.window.toggleReviewRateSetup(amns.id, false);
        assert.equal(node('group_rate_setup_' + amns.id).hidden, true);
        assert.equal(node('group_rate_toggle_' + amns.id).hidden, false);
        assert.equal(node('group_rate_' + amns.id).value, '');
        assert.equal(node('group_policy_qty_' + amns.id).value, '');
        assert.equal(rateCalls, 0);
        ctx.window.toggleReviewRateSetup(amns.id, true);
        node('group_rate_' + amns.id).value = '300';
        await ctx.window.configureReviewRate(amns.id);
        assert.equal(rateCalls, 0, 'missing policy needs explicit allowed quantity');
        assert.match(errorText(), /whole unit allowed quantity/);
        node('group_policy_qty_' + amns.id).value = '1';
        await ctx.window.configureReviewRate(amns.id);
        assert.equal(rateCalls, 1);
        assert.match(node('indRevTransactions').innerHTML, /₹300\.00/);
        assert.equal(pending(amns), 1, 'configuration is not an approval');
        assert.doesNotMatch(quickButton(amns, 'Deduct'), /disabled/);
        assert.match(quickButton(lt, 'Deduct'), / disabled /);
        assert.match(reviewMarkup(), /₹300\.00 × 1 = <strong>₹300\.00<\/strong>/);
        assert.match(node('stg2RateNoteText').textContent, /₹300\.00 includes configured rates only.*excludes 1 pending review with/);
        assert.match(node('reviewStage2Cards').innerHTML, /1 of 2 pending reviews need a rate/);
        assert.doesNotMatch(node('reviewStage2Cards').innerHTML, /Rates configured/);
        assert.equal(node('indRevGeneralReason').value, 'Synthetic approval');
        assert.equal(node('indRevApprovedBy').value, 'Test Admin');
        assert.equal(recoveries('TEST001').length, 0);
        assert.doesNotMatch(reviewMarkup(), new RegExp('id="group_rate_setup_' + amns.id + '"'));
        ctx.window.toggleReviewRateSetup(lt.id, true);
        node('group_rate_' + lt.id).value = '300';
        await ctx.window.configureReviewRate(lt.id);
        assert.equal(rateCalls, 2);
        assert.equal(db.getState().policies.find(row => row.unit === 'L&T').yearly_entitlement, 0);
        assert.equal(db.getState().policies.find(row => row.unit === 'AMNS-PORT').yearly_entitlement, 1);
        assert.equal(recoveries('TEST001').length, 0);
        rows = await open('TEST001');
        assert.equal(node('stg2RateNote').hidden, true);
        assert.equal(node('sumAmtPending').textContent, '₹600.00');
        assert.doesNotMatch(node('reviewStage2Cards').innerHTML, /Deduction rate missing or zero/);
        assert.match(node('reviewStage2Cards').innerHTML, /review-status-label--success[^>]*>.*Rates configured/);
        assert.match(node('indRevTransactions').innerHTML, /review-notice--success/);
        run('renderReviewStage1Rows([emp])');
        assert.match(node('reviewStage1Rows').innerHTML, /₹600\.00/);
        assert.doesNotMatch(node('reviewStage1Rows').innerHTML, /Partial estimate|review-status-label--error/);
        amns = rows.find(r => r.unit === 'AMNS-PORT');
        lt = rows.find(r => r.unit === 'L&T');
        assert.match(node('indRevTransactions').innerHTML, /₹300\.00/);
        setRate('AMNS-PORT', 0);
        await approve(amns, 'Deduct');
        assert.equal(calls, 1);
        assert.match(errorText(), /positive Deduction Rate.*AMNS-PORT/);
        assert.ok(modalOpen());
        assert.equal(node('testQuickButton').disabled, false);
        assert.equal(pending(amns), 1);

        setRate('AMNS-PORT', 300);
        rows = await open('TEST001');
        amns = rows.find(r => r.unit === 'AMNS-PORT');
        lt = rows.find(r => r.unit === 'L&T');
        assert.equal(node('indRevError').hidden, true);
        node('indRevApprovedBy').value = '';
        await approve(amns, 'Deduct');
        assert.match(errorText(), /approval name and general reason/);
        assert.equal(calls, 1);
        node('indRevApprovedBy').value = 'Test Admin';

        let release;
        waitBeforeCommit = new Promise(resolve => { release = resolve; });
        const saving = approve(amns, 'Deduct');
        assert.equal(node('testQuickButton').disabled, true);
        await approve(amns, 'Deduct');
        await approve(lt, 'Deduct');
        ctx.window.closeIndividualReviewModal();
        assert.ok(modalOpen());
        assert.equal(calls, 2, 'only one IPC call may be in flight');
        release();
        await saving;
        waitBeforeCommit = null;
        assert.equal(pending(amns), 0);
        assert.equal(pending(lt), 1);
        assert.doesNotMatch(auditMarkup(), /AMNS-PORT — Shoes 530/, 'completed group must not remain in the active allocation audit');
        assert.match(auditMarkup(), /L&amp;T — Shoes 530/);
        assert.equal(node('indRevGeneralReason').value, 'Synthetic approval');
        await approve(lt, 'Deduct');
        assert.match(node('indRevCalculatedTotals').innerHTML, /processed/);
        assert.equal(node('indRevPreviewTitle').textContent, 'Review status');
        assert.equal(node('indRevPreviewStrip').hidden, true);
        assert.equal(node('indRevAllocationDetails').hidden, true);
        assert.equal(auditMarkup(), '', 'finished session must clear the active allocation audit');
        assert.equal(node('indRevHistoryRows').innerHTML, '');
        assert.equal(node('indRevHistoryBtn').hidden, true);
        ctx.window.openReviewHistory();
        assert.equal(node('reviewHistoryDialog').open, false);

        assert.equal(recoveries('TEST001').length, 2);
        assert.equal(recoveries('TEST001').reduce((sum, row) => sum + row.amount, 0), 600);
        assert.equal(node('indRevError').hidden, true);

        rows = await open('TEST002');
        await approve(rows[0], 'Waive');
        await approve(rows[1], 'Hold');
        const decisions = db.getReviewQueueStage2('TEST002');
        assert.equal(decisions.reduce((sum, row) => sum + row.sum_waive, 0), 1);
        assert.equal(decisions.reduce((sum, row) => sum + row.sum_hold, 0), 1);
        assert.equal(recoveries('TEST002').length, 0);
        await run('loadReviewStage2(emp, {preserveModal: true})');
        assert.equal(node('stg2RateNote').hidden, true, 'no pending reviews means no missing-rate estimate warning');
        assert.match(node('reviewStage2Cards').innerHTML, /Waived:/);
        assert.match(node('reviewStage2Cards').innerHTML, /On Hold:/);
        assert.match(node('reviewStage2Cards').innerHTML, /Manage Hold/);
        assert.doesNotMatch(node('reviewStage2Cards').innerHTML, /Rates configured|Deduction rate missing or zero/);

        const [split] = await open('TEST003');
        assert.equal(node('indRevPreviewStrip').hidden, true);
        ctx.window.toggleReviewSplit(split.id, true);
        assert.equal(node('indRevPreviewStrip').hidden, false);
        ctx.window.toggleReviewSplit(split.id, false);
        assert.equal(node('indRevPreviewStrip').hidden, true);
        ctx.window.toggleReviewSplit(split.id, true);
        assert.match(quickButton(split, 'Deduct'), / disabled /);
        assert.match(reviewMarkup().match(new RegExp('<input[^>]*id="group_deduct_' + split.id + '"[^>]*>'))[0], / disabled /);
        node('group_waive_' + split.id).value = '1';
        node('group_hold_' + split.id).value = '2';
        ctx.window.updateGroupedReviewSummary();
        assert.equal(node('group_save_' + split.id).disabled, false, 'waive/hold-only split remains valid without a rate');
        node('group_deduct_' + split.id).value = '1';
        node('group_waive_' + split.id).value = '1';
        node('group_hold_' + split.id).value = '1';
        ctx.window.updateGroupedReviewSummary();
        assert.equal(node('group_save_' + split.id).disabled, true);
        assert.match(node('indRevCalculatedTotals').innerHTML, /Rate required/);
        await approve(split, null);
        assert.match(errorText(), /positive Deduction Rate/);
        assert.equal(pending(split), 3);
        setRate('SPLIT', 300);
        const [readySplit] = await open('TEST003');
        ctx.window.toggleReviewSplit(readySplit.id, true);
        assert.equal(node('indRevPreviewStrip').hidden, false);
        assert.doesNotMatch(quickButton(readySplit, 'Deduct'), /disabled/);
        assert.doesNotMatch(reviewMarkup().match(new RegExp('<input[^>]*id="group_deduct_' + readySplit.id + '"[^>]*>'))[0], / disabled /);
        node('group_deduct_' + readySplit.id).value = '1';
        node('group_waive_' + readySplit.id).value = '1';
        node('group_hold_' + readySplit.id).value = '1';
        ctx.window.updateGroupedReviewSummary();
        assert.equal(node('group_save_' + readySplit.id).disabled, false);
        await approve(readySplit, null);
        assert.equal(recoveries('TEST003')[0].amount, 300);

        const [refresh] = await open('TEST004');
        failRefresh = true;
        await approve(refresh, 'Deduct');
        assert.ok(modalOpen());
        assert.match(errorText(), /Decision saved, but the review could not refresh/);
        const previousCalls = calls;
        await approve(refresh, 'Deduct');
        assert.equal(calls, previousCalls, 'post-save refresh failure must not permit retry');
        assert.equal(recoveries('TEST004')[0].amount, 300);
        assert.equal(node('testCloseButton').disabled, false);
        failRefresh = false;
        ctx.window.closeIndividualReviewModal();
        assert.equal(modalOpen(), false);
        // Closing starts an async summary refresh.
        await new Promise(resolve => setImmediate(resolve));
        // The current posting is read from the employee master; pending periods
        // come from undecided distribution children, including grouped issues.
        db.upsertAnnualPolicy({ item_name: 'Shoes 530', financial_year: 2025, allowed_quantity: 0 });
        setRate('OLD-UNIT', 10);
        db.recalculateReviews();
        db.updateEmployee({ employee_code: 'TEST005', employee_name: 'Synthetic Multi-Year', unit: 'NEW-UNIT' });
        const multiSummary = db.getReviewQueueStage1().find(row => row.employee_code === 'TEST005');
        assert.equal(multiSummary.current_unit, 'NEW-UNIT');
        assert.equal(multiSummary.payroll_month, 'Multiple periods');
        assert.equal(multiSummary.estimated_deduction, 30);
        const multiRows = await open('TEST005');
        assert.equal(multiRows.length, 2);
        assert.match(reviewMarkup(), /FY 2025–26/);
        assert.match(reviewMarkup(), /FY 2026–27/);
        assert.equal(node('indRevHistoryBtn').hidden, false);
        await approve(multiRows.find(row => row.financial_year === 2026), 'Waive');
        assert.equal(db.getReviewQueueStage1().find(row => row.employee_code === 'TEST005').payroll_month, 'Multiple periods', 'two pending months in a single FY group must not be mislabeled as one month');
        assert.equal(recoveries('TEST005').length, 0);
        ctx.window.closeIndividualReviewModal();
        await new Promise(resolve => setImmediate(resolve));
        ctx.auditFixture = [{ unit: '<Unit>', item_name: 'Test Item', issued_qty: 9, allowed_qty: 2, excess_qty: 7, sum_deduct: 2, sum_waive: 1, sum_hold: 1, child_items: [
            { uniform_issue_id: 1, issued_quantity: 7, entitlement_consumed: 2, issue_excess_quantity: 5, quantity: 3, deducted_quantity: 2, waived_quantity: 1, held_quantity: 0, remaining_quantity: 0 },
            { uniform_issue_id: null, quantity: 4, held_quantity: 1, remaining_quantity: 3 }
        ] }];
        run('renderReviewAllocationHistory(auditFixture)');
        assert.match(auditMarkup(), /&lt;Unit&gt; — Test Item/);
        assert.match(auditMarkup(), /<td>7<\/td><td>2<\/td><td>5<\/td>\s*<td>3<\/td><td>2<\/td>/);
        assert.match(auditMarkup(), /<td>Not available<\/td><td>Not available<\/td><td>Not available<\/td>/);
        run('renderReviewAllocationHistory([])');
        assert.equal(node('indRevAllocationDetails').hidden, true);

        console.log('PASS: inline rate creation/update, missing/zero rates, backend error feedback, modal state, exact recovery, serialized clicks, waiver/hold, split, post-save refresh failure.');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
