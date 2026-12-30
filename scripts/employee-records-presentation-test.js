const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');

async function main() {
    const nodes = new Map();
    const node = id => {
        if (!nodes.has(id)) nodes.set(id, { value: '', innerHTML: '', textContent: '' });
        return nodes.get(id);
    };
    const handlers = {};
    const incoming = {
        incoming_employee: { employee_code: 'TEST001', employee_name: 'Incoming <name>', father_name: 'Parent', unit: 'AMNS-PORT' },
        incoming_issues: [{ item_name: 'Whistle', quantity: 1, unit: 'AMNS-PORT', issue_period_label: 'Apr 2026', actual_price: 15, current_amount: 15, import_source: { file_name: 'test.xlsx' }, source_row: 2 }]
    };
    const blocked = { id: 1, status: 'Pending', reason: 'Original reason preserved', candidates: [], incoming,
        importSources: [{ file_name: 'test.xlsx', selected_sheet: 'Distribution', id: 42 }],
        codeConflict: true, codeOwnerConflict: true, conflictingEmployee: { employee_code: 'TEST001', employee_name: 'Existing owner' } };
    const candidate = { id: 10, employee_code: 'TEST002', employee_name: 'Existing name', father_name: 'Parent', unit: 'RAYZON',
        distribution_name_history: [{ employee_name: 'Historical name', record_count: 2 }],
        unit_history: [{ unit: 'RAYZON', distribution_rows: 2 }], distribution_history: incoming.incoming_issues };
    const multiple = { ...blocked, id: 2, codeConflict: false, codeOwnerConflict: false, candidates: [candidate, { ...candidate, id: 11, employee_code: 'TEST003', employee_name: 'Second candidate' }] };
    const sameCode = { ...blocked, id: 3, codeConflict: false, sameCodeIdentityConflict: true, candidates: [candidate] };
    const historical = { ...blocked, id: -4, isHistoricalConflict: true, conflictingHistoricalName: 'Historical name', historicalRecordCount: 2 };
    const resolved = { ...blocked, id: 5, status: 'Resolved', resolution: 'Different Employees', resolvedEmployee: { employee_code: 'NEW001' } };
    let error, payload;
    const panels = [10, 11].map(id => ({ dataset: { candidateId: String(id) }, style: {} }));
    const ctx = vm.createContext({
        document: { getElementById: node, addEventListener(type, fn) { handlers[type] = fn; },
            querySelector(selector) { return node(selector); },
            querySelectorAll() { return panels; } },
        window: { uniformManager: { getEmployeeIdentityReviews: async () => [blocked, multiple, sameCode, historical, resolved],
            resolveEmployeeIdentityReview: async data => { payload = data; return { employeeCode: 'NEW001' }; } } },
        toast() {}, showImportError: value => { error = value; }
    });
    vm.runInContext(read('employees/identityReviews.js'), ctx);
    await ctx.window.loadEmployeeIdentityReviews();
    assert.equal(node('identityReviewPendingCount').textContent, '4');
    const html = ctx.renderIdentityReviewCase(blocked);
    assert.match(html, /Code already in use/);
    assert.match(html, /Linking is blocked/);
    assert.match(html, /Existing candidate details are no longer available/);
    assert.match(html, /Incoming &lt;name&gt;/);
    assert.match(html, /Original reason preserved/);
    assert.match(html, /Incoming distributions \(1\)/);
    assert.match(html, /test\.xlsx/);
    assert.match(html, /15\.00/);
    assert.doesNotMatch(html, /<details open/);
    assert.match(html, /data-identity-resolve="Same Employee"[^>]*disabled/);
    assert.ok(html.indexOf('data-identity-new-code') < html.indexOf('data-identity-resolve'));
    const multi = ctx.renderIdentityReviewCase(multiple);
    assert.match(multi, /data-candidate-id="10">/);
    assert.match(multi, /data-candidate-id="11" style="display:none"/);
    assert.match(multi, /Historical name/);
    assert.match(multi, /Comparison details/);
    assert.match(multi, /Historical uniform distributions \(1\)/);
    handlers.change({ target: { id: '', matches: () => true, dataset: { identityCandidate: '2' }, value: '11' } });
    assert.equal(panels[0].style.display, 'none');
    assert.equal(panels[1].style.display, '');
    assert.match(node('[data-comparison="2"]').innerHTML, /Second candidate/);
    const same = ctx.renderIdentityReviewCase(sameCode);
    assert.match(same, /Identity conflict/);
    assert.doesNotMatch(same, /data-identity-resolve="Same Employee"[^>]*disabled/);
    assert.doesNotMatch(ctx.renderIdentityReviewCase(historical), /data-identity-resolve="Same Employee"/);
    assert.match(ctx.renderIdentityReviewCase(historical), /Historical evidence/);
    assert.doesNotMatch(ctx.renderIdentityReviewCase(resolved), /data-identity-resolve=/);
    const button = { dataset: { identityReview: '1', identityResolve: 'Different Employees' }, disabled: false };
    const click = () => handlers.click({ target: { closest: () => button } });
    await click();
    assert.match(error, /distinct employee code/);
    assert.equal(payload, undefined);
    node('[data-identity-new-code="1"]').value = ' NEW001 ';
    await click();
    assert.equal(payload.reviewId, 1);
    assert.equal(payload.resolution, 'Different Employees');
    assert.equal(payload.newEmployeeCode, 'NEW001');

    const page = read('index.html');
    for (const label of ['Records Shown', 'Item Entries', 'Item Types', 'issued / allowed quantity', 'No Policy']) assert.ok(page.includes(label));
    const renderer = read('inventory/inventory.js');
    assert.ok(renderer.includes('${issued} / No Policy') && renderer.includes('${issued} / ${allowed}'));
    assert.match(read('styles/premium-theme.css'), /\.identity-record-grid\s*\{\s*display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
    console.log('Employee Records presentation PASS');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
