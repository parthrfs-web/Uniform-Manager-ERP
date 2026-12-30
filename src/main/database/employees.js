const { codeKey, identityField, possibleSamePerson, identityConflicts, validCode } = require('../services/employee-identity');
const CODE_TABLES = ['uniform_issues', 'review_queue', 'review_queue_items', 'review_hold_events', 'payroll_batch_records', 'salary_deductions', 'waive_records', 'review_decisions', 'recovery_records'];
const pairKey = (a, b) => 'existing-pair:' + [Number(a), Number(b)].sort((x,y) => x-y).join(':');
function nextGeneratedCode(all) {
    const used = new Set(all('SELECT employee_code FROM employees').map((row) => String(row.employee_code || '').trim().toUpperCase()));
    all('SELECT alias_code FROM employee_code_aliases').forEach((row) => used.add(String(row.alias_code || '').trim().toUpperCase()));
    let next = 1;
    for (const code of used) {
        const match = code.match(/^EMP(\d{6,})$/);
        if (match) next = Math.max(next, Number(match[1]) + 1);
    }
    let candidate;
    do { candidate = `EMP${String(next++).padStart(6, '0')}`; } while (used.has(candidate));
    return candidate;
}

module.exports = ({ db, scalar, all, save, audit, now, normalizeLabel, isIgnoredIssueItemName, classifyReviewReason, extractAmount, generateDeductionPdf }) => {
    const owners = code => all("SELECT * FROM employees").filter(e => codeKey(e.employee_code) === codeKey(code));
    const aliasOwners = code => all("SELECT * FROM employee_code_aliases").filter(a => codeKey(a.alias_code) === codeKey(code));
    function candidateDetails(employee) {
        if (!employee) return null;
        const out = { ...employee };
        out.distribution_history = all(`SELECT u.*, p.actual_price, (u.quantity * COALESCE(p.actual_price, 0)) AS current_amount FROM uniform_issues u LEFT JOIN actual_item_prices p ON lower(trim(p.item_name)) = lower(trim(u.item_name)) WHERE u.employee_code = ? ORDER BY u.id`, [employee.employee_code]);
        out.distribution_name_history = all("SELECT employee_name, COUNT(*) AS record_count FROM uniform_issues WHERE employee_code = ? GROUP BY employee_name", [employee.employee_code]);
        out.unit_history = all("SELECT unit, MIN(issued_at) AS first_seen, MAX(issued_at) AS last_seen, COUNT(*) AS distribution_rows FROM uniform_issues WHERE employee_code = ? GROUP BY unit", [employee.employee_code]);
        return out;
    }
    function addAlias(code, employeeId) {
        if (!validCode(code)) return;
        const existing = aliasOwners(code);
        if (existing.some(a => Number(a.employee_id) !== Number(employeeId))) throw new Error("Employee code is already linked to another employee.");
        if (!existing.length) db.run("INSERT INTO employee_code_aliases (alias_code, employee_id, created_at) VALUES (?, ?, ?)", [code, employeeId, now()]);
    }
    function moveCode(oldCode, newCode, sourceId, targetId) {
        for (const table of CODE_TABLES) {
            for (const entry of all(`SELECT DISTINCT employee_code FROM ${table}`)) {
                if (entry.employee_code != null && codeKey(entry.employee_code) === codeKey(oldCode)) db.run(`UPDATE ${table} SET employee_code=? WHERE employee_code=?`,[newCode,entry.employee_code]);
            }
        }
        // Keep incoming source snapshots and historical audit messages intact. Only live targets and candidate IDs move.
        for (const r of all("SELECT id, candidate_employee_ids, incoming_payload FROM employee_identity_reviews")) {
            const payload = JSON.parse(r.incoming_payload || "{}");
            const ids = JSON.parse(r.candidate_employee_ids || "[]").map(Number);
            const nextIds = [...new Set(ids.map(id => id === Number(sourceId) ? Number(targetId) : id))];
            const targetChanged = Boolean(payload.resolution_employee_code && codeKey(payload.resolution_employee_code) === codeKey(oldCode));
            if (targetChanged) payload.resolution_employee_code = newCode;
            if (targetChanged || JSON.stringify(ids) !== JSON.stringify(nextIds)) db.run("UPDATE employee_identity_reviews SET candidate_employee_ids=?, incoming_payload=? WHERE id=?", [JSON.stringify(nextIds), JSON.stringify(payload), r.id]);
        }
    }
    function fillMissingUnits(code, unit) {
        if (!String(unit || "").trim()) throw new Error("Select the correct unit before filling missing units.");
        // Do not change nonblank historical units, quantities, review IDs or finalized amounts.
        db.run("UPDATE uniform_issues SET unit=? WHERE employee_code=? AND trim(COALESCE(unit, ''))=''", [unit, code]);
        const parents = all("SELECT id FROM review_queue WHERE employee_code=? AND trim(COALESCE(unit, ''))=''", [code]);
        for (const parent of parents) {
            const linked = all("SELECT DISTINCT trim(COALESCE(u.unit, '')) AS unit FROM review_queue_items q JOIN uniform_issues u ON u.id=q.uniform_issue_id WHERE q.review_queue_id=?", [parent.id]);
            if (!linked.length || linked.some(row => codeKey(row.unit) !== codeKey(unit))) continue;
            db.run("UPDATE review_queue SET unit=? WHERE id=?", [unit, parent.id]);
            for (const table of ["salary_deductions", "waive_records", "review_decisions"]) db.run(`UPDATE ${table} SET unit=? WHERE review_id=? AND trim(COALESCE(unit, ''))=''`, [unit,parent.id]);
        }
    }
    return ({
    getEmployeeCodeAliases() {
        return all(`SELECT a.alias_code, e.employee_code, e.id AS employee_id
            FROM employee_code_aliases a JOIN employees e ON e.id = a.employee_id
            ORDER BY a.id`);
    },

    getEmployeeIdentityEvidence(employeeCodes = []) {
        const sourceCodes = [...new Set((Array.isArray(employeeCodes) ? employeeCodes : [])
            .map((code) => String(code || '').trim()).filter(Boolean))];
        const normalizedCodes = [...new Set(sourceCodes.map((code) => code.toUpperCase()))];
        if (!normalizedCodes.length) return { distributionNames: [], resolvedMatches: [] };
        const existingCodes = all(`SELECT employee_code FROM employees WHERE upper(trim(employee_code)) IN (${normalizedCodes.map(() => '?').join(',')})`, normalizedCodes).map((row) => row.employee_code);
        const aliasRows = all(`SELECT a.alias_code, e.employee_code FROM employee_code_aliases a JOIN employees e ON e.id = a.employee_id
            WHERE upper(trim(a.alias_code)) IN (${normalizedCodes.map(() => '?').join(',')})`, normalizedCodes);
        const historyCodes = [...new Set([...sourceCodes, ...existingCodes, ...aliasRows.flatMap((row) => [row.alias_code, row.employee_code])].filter(Boolean))];
        const distributionNames = [];
        for (let start = 0; start < historyCodes.length; start += 400) {
            const chunk = historyCodes.slice(start, start + 400);
            if (!chunk.length) continue;
            distributionNames.push(...all(`SELECT employee_code, employee_name, COUNT(*) AS record_count
                FROM uniform_issues WHERE employee_code IN (${chunk.map(() => '?').join(',')}) AND trim(COALESCE(employee_name, '')) <> ''
                GROUP BY employee_code, lower(trim(employee_name))`, chunk));
        }
        const resolvedMatches = all(`SELECT incoming_code, incoming_payload, resolution FROM employee_identity_reviews
            WHERE status = 'Resolved' AND resolution IN ('Same Employee', 'Different Employees') AND review_key NOT LIKE 'existing-pair:%' ORDER BY id DESC`)
            .flatMap((review) => {
                try {
                    const payload = JSON.parse(review.incoming_payload || '{}');
                    const employee = payload.incoming_employee || {};
                    if (!normalizedCodes.includes(String(review.incoming_code || employee.employee_code || '').trim().toUpperCase())
                        || !payload.resolution_employee_code || !employee.employee_name) return [];
                    return [{
                        source_code: String(review.incoming_code || employee.employee_code || '').trim(),
                        employee_code: String(payload.resolution_employee_code).trim(),
                        employee_name: employee.employee_name,
                        father_name: employee.father_name || '',
                        mobile_number: employee.mobile_number || '',
                        resolution: review.resolution,
                    }];
                } catch { return []; }
            });
        return { distributionNames, resolvedMatches };
    },

    getEmployeeIdentityReviews() {
        const importedReviews = all(`SELECT * FROM employee_identity_reviews ORDER BY CASE status WHEN 'Pending' THEN 0 ELSE 1 END, id DESC`).map((review) => {
            const candidateIds = JSON.parse(review.candidate_employee_ids || '[]').map(Number);
            const candidates = candidateIds.map(id => candidateDetails(all('SELECT * FROM employees WHERE id = ?', [id])[0])).filter(Boolean);
            const incoming = JSON.parse(review.incoming_payload || '{}');
            const importIds = [...new Set((incoming.incoming_issues || []).map((issue) => Number(issue._import_id)).filter(Number.isFinite))];
            const importSources = importIds.map((id) => all('SELECT id, file_name, file_path, selected_sheet, imported_at, import_hash FROM imports WHERE id = ?', [id])[0]).filter(Boolean);
            const currentPrices = new Map(all('SELECT item_name, actual_price FROM actual_item_prices').map((row) => [String(row.item_name || '').trim().toLowerCase(), Number(row.actual_price || 0)]));
            (incoming.incoming_issues || []).forEach((issue) => {
                issue.actual_price = currentPrices.get(String(issue.item_name || '').trim().toLowerCase()) ?? 0;
                issue.current_amount = Number(issue.quantity || 0) * issue.actual_price;
                issue.import_source = importSources.find((source) => Number(source.id) === Number(issue._import_id)) || incoming.import_source || null;
            });
            incoming.import_sources = importSources.length ? importSources : (incoming.import_source ? [incoming.import_source] : []);
            const sourceCode = String(incoming.incoming_employee?.employee_code || review.incoming_code || '').trim();
            const codeOwner = sourceCode ? owners(sourceCode)[0] : null;
            const aliasOwner = sourceCode ? all('SELECT * FROM employees WHERE id=?', [aliasOwners(sourceCode)[0]?.employee_id || -1])[0] : null;
            const owner = codeOwner || aliasOwner;
            const codeConflict = Boolean(owner && !candidateIds.includes(Number(owner.id)));
            const resolvedEmployee = incoming.resolution_employee_code
                ? all('SELECT id, employee_code, employee_name FROM employees WHERE employee_code = ?', [incoming.resolution_employee_code])[0] || null
                : null;
            return {
                ...review, candidate_employee_ids: candidateIds, candidates, incoming, importSources: incoming.import_sources,
                codeConflict: Boolean(owner && (!candidateIds.includes(Number(owner.id))
                    || (incoming.incoming_employee?.code_conflict && incoming.incoming_employee?.alternate_identity_candidate))),
                codeOwnerConflict: Boolean(owner),
                sameCodeIdentityConflict: Boolean(incoming.incoming_employee?.code_conflict && owner
                    && candidateIds.includes(Number(owner.id)) && !incoming.incoming_employee?.alternate_identity_candidate),
                conflictingEmployee: owner || null, resolvedEmployee,
            };
        });
        const historicalReviews = all(`
            SELECT e.id AS employee_id, e.employee_code, e.employee_name, e.father_name, e.unit, e.godown,
                e.mobile_number, e.designation, e.status,
                lower(trim(u.employee_name)) AS historical_name_key,
                MIN(trim(u.employee_name)) AS historical_name,
                COUNT(*) AS record_count,
                MIN(u.issued_at) AS first_seen, MAX(u.issued_at) AS last_seen,
                GROUP_CONCAT(DISTINCT COALESCE(NULLIF(trim(u.unit), ''), 'Unit not recorded')) AS units,
                GROUP_CONCAT(DISTINCT COALESCE(NULLIF(trim(u.issue_period_label), ''),
                    CASE WHEN u.issue_month IS NOT NULL AND u.issue_year IS NOT NULL
                        THEN printf('%02d/%04d', u.issue_month, u.issue_year) ELSE 'Period not recorded' END)) AS periods
            FROM employees e JOIN uniform_issues u ON upper(trim(u.employee_code)) = upper(trim(e.employee_code))
            WHERE trim(COALESCE(u.employee_name, '')) <> ''
              AND lower(trim(u.employee_name)) <> lower(trim(e.employee_name))
              AND NOT EXISTS (
                  SELECT 1 FROM employee_identity_reviews r
                  WHERE r.status = 'Resolved' AND r.resolution = 'Same Employee'
                    AND (upper(trim(r.incoming_code)) = upper(trim(e.employee_code)) OR upper(trim(json_extract(r.incoming_payload, '$.resolution_employee_code'))) = upper(trim(e.employee_code)))
                    AND lower(trim(json_extract(r.incoming_payload, '$.incoming_employee.employee_name'))) = lower(trim(u.employee_name))
              )
            GROUP BY e.id, lower(trim(u.employee_name))
            ORDER BY e.employee_code, historical_name
        `).map((conflict) => {
            const histories = all(`SELECT u.id AS distribution_id, u.employee_code, u.employee_name, u.unit, u.godown,
                    u.item_name, u.quantity, u.issue_period_label, u.issue_month, u.issue_year,
                    u.source_sheet, u.source_row, u.import_id, u.issued_at,
                    i.file_name AS import_file_name, i.file_path AS import_file_path,
                    i.selected_sheet AS import_selected_sheet, i.imported_at
                FROM uniform_issues u LEFT JOIN imports i ON i.id = u.import_id
                WHERE upper(trim(u.employee_code)) = upper(trim(?))
                  AND lower(trim(u.employee_name)) = ?
                ORDER BY COALESCE(u.issue_year, 9999), COALESCE(u.issue_month, 99), u.id`,
                [conflict.employee_code, conflict.historical_name_key]);
            const reviewKey = `historical-name:${conflict.employee_id}:${conflict.historical_name_key}`;
            return {
                id: `historical-${conflict.employee_id}-${encodeURIComponent(conflict.historical_name_key)}`,
                employee_code: conflict.employee_code,
                status: 'Pending', resolution: null, reason: 'Detected conflict: historical distribution name differs from the employee master. This is potential identity evidence, not a confirmed duplicate.',
                isHistoricalConflict: true, review_key: reviewKey,
                candidates: [{ ...conflict, distribution_history: histories,
                    distribution_name_history: all(`SELECT employee_name, COUNT(*) AS record_count FROM uniform_issues WHERE employee_code = ? AND trim(COALESCE(employee_name, '')) <> '' GROUP BY lower(trim(employee_name)) ORDER BY record_count DESC, employee_name`, [conflict.employee_code]),
                    unit_history: all(`SELECT unit, MIN(issued_at) AS first_seen, MAX(issued_at) AS last_seen, COUNT(*) AS distribution_rows FROM uniform_issues WHERE employee_code = ? AND trim(COALESCE(unit, '')) <> '' GROUP BY unit ORDER BY last_seen DESC`, [conflict.employee_code]) }],
                conflictingHistoricalName: conflict.historical_name,
                historicalRecordCount: Number(conflict.record_count),
                historicalPeriods: conflict.periods || '', historicalUnits: conflict.units || '',
                incoming: { incoming_employee: { employee_code: conflict.employee_code, employee_name: conflict.historical_name, unit: conflict.units || '' },
                    incoming_issues: histories.map((row) => ({ ...row, import_source: { file_name: row.import_file_name, file_path: row.import_file_path, selected_sheet: row.import_selected_sheet, imported_at: row.imported_at, id: row.import_id } })) },
                importSources: [...new Map(histories.filter((row) => row.import_id).map((row) => [row.import_id, { id: row.import_id, file_name: row.import_file_name, file_path: row.import_file_path, selected_sheet: row.import_selected_sheet, imported_at: row.imported_at }])).values()],
                codeConflict: false, codeOwnerConflict: false, sameCodeIdentityConflict: false,
            };
        });
        const employees = all("SELECT * FROM employees ORDER BY id");
        const dismissed = new Set(all("SELECT review_key FROM employee_identity_reviews WHERE status='Resolved' AND review_key LIKE 'existing-pair:%'").map(r => r.review_key));
        const byEvidence = new Map();
        const pairs = new Map();
        for (const employee of employees) {
            const name = identityField(employee.employee_name);
            if (!name) continue;
            for (const field of ['father_name','mobile_number']) {
                const value = identityField(employee[field]);
                if (!value) continue;
                const key = JSON.stringify([name,field,value]);
                const prior = byEvidence.get(key) || [];
                for (const candidate of prior) {
                    if (codeKey(candidate.employee_code) === codeKey(employee.employee_code)) continue;
                    const id = pairKey(employee.id,candidate.id);
                    if (!dismissed.has(id) && !pairs.has(id)) pairs.set(id,[candidate,employee]);
                }
                prior.push(employee); byEvidence.set(key,prior);
            }
        }
        const codeGroups = new Map();
        for (const e of employees) { const key=codeKey(e.employee_code); const list=codeGroups.get(key)||[]; list.push(e); codeGroups.set(key,list); }
        const ambiguousCodes = [...codeGroups.values()].filter(list => list.length > 1).map(list => ({
            id: 'legacy-code:' + list.map(e => e.id).join(':'), status:'Pending', isAmbiguousCode:true,
            reason:'Multiple saved employee masters already share the same code. Distribution ownership cannot be inferred safely. Review original source records before any reassignment.',
            candidates:list.slice(0,-1).map(candidateDetails), incoming:{incoming_employee:list[list.length-1],incoming_issues:[]},
            importSources:[],codeConflict:false,codeOwnerConflict:false
        }));
        const existingPairs = [...pairs].map(([id,[a,b]]) => ({
            id, review_key: id, status: 'Pending', isExistingPair: true, reason: 'Two saved employee records share a name and father name or mobile number. Review both histories before linking.',
            candidates: [candidateDetails(a)], incoming: { incoming_employee: b, incoming_issues: candidateDetails(b).distribution_history },
            importSources: [], codeConflict: false, codeOwnerConflict: false
        }));
        const resolvedPairs = importedReviews.filter(r => String(r.review_key).startsWith('existing-pair:')).map(r => ({
            ...r, isExistingPair:true, candidates:r.incoming.existing_employee ? [r.incoming.existing_employee] : [],
            codeConflict:false,codeOwnerConflict:false
        }));
        return [...importedReviews.filter(r => !String(r.review_key).startsWith('existing-pair:')), ...ambiguousCodes, ...existingPairs, ...historicalReviews, ...resolvedPairs];
    },

    createEmployeeIdentityReviews(cases = [], importId = null) {
        if (!Array.isArray(cases) || !cases.length) return 0;
        const hashes = new Map(all("SELECT id,import_hash FROM imports").map(r=>[Number(r.id),r.import_hash]));
        const stagedKey = issue => JSON.stringify([hashes.get(Number(issue._import_id)) || 'id:'+issue._import_id,issue.source_sheet,issue.source_row,issue.item_name,issue.quantity,issue.issue_period_label,issue.unit,issue.godown]);
        const personKey = p => JSON.stringify([codeKey(p?.employee_code),identityField(p?.employee_name),identityField(p?.father_name),identityField(p?.mobile_number),identityField(p?.designation)]);
        const pendingRows = all("SELECT * FROM employee_identity_reviews WHERE status='Pending'");
        db.run('BEGIN TRANSACTION');
        try {
            for (const identityCase of cases) {
                const candidateIds = [...new Set([...(identityCase.candidate_employee_ids || []).map(Number),
                    ...(identityCase.candidate_employee_codes || []).flatMap(code => owners(code).map(e => Number(e.id)))])].filter(id => Number.isInteger(id) && id > 0);
                const incoming = { ...identityCase, incoming_issues: (identityCase.incoming_issues || []).map((issue) => ({ ...issue, _import_id: importId })) };
                const existing = all("SELECT * FROM employee_identity_reviews WHERE review_key = ? AND status = 'Pending'", [identityCase.review_key])[0]
                    || pendingRows.find(r => {
                        const old = JSON.parse(r.incoming_payload || '{}');
                        return personKey(old.incoming_employee) === personKey(incoming.incoming_employee) &&
                            JSON.stringify(JSON.parse(r.candidate_employee_ids || '[]').map(Number).sort((a,b)=>a-b)) === JSON.stringify([...candidateIds].sort((a,b)=>a-b));
                    });
                if (existing) {
                    const stored = JSON.parse(existing.incoming_payload || '{}');
                    const seen = new Set((stored.incoming_issues || []).map(stagedKey));
                    for (const issue of incoming.incoming_issues) {
                        const key = stagedKey(issue);
                        if (!seen.has(key)) { stored.incoming_issues.push(issue); seen.add(key); }
                    }
                    stored.incoming_rows = [...new Map([...(stored.incoming_rows || []), ...(incoming.incoming_rows || [])].map(row => [JSON.stringify(row),row])).values()];
                    db.run('UPDATE employee_identity_reviews SET incoming_payload = ?, candidate_employee_ids=? WHERE id = ?', [JSON.stringify(stored), JSON.stringify([...new Set([...JSON.parse(existing.candidate_employee_ids || '[]'), ...candidateIds])]), existing.id]);
                } else {
                    db.run(`INSERT INTO employee_identity_reviews (review_key, incoming_code, candidate_employee_ids, incoming_payload, import_id, status, reason, created_at)
                        VALUES (?, ?, ?, ?, ?, 'Pending', ?, ?)`, [identityCase.review_key, identityCase.incoming_employee?.employee_code || '', JSON.stringify(candidateIds), JSON.stringify(incoming), importId, identityCase.reason || '', now()]);
                }
            }
            db.run('COMMIT');
        } catch (error) {
            db.run('ROLLBACK');
            throw error;
        }
        save();
        return cases.length;
    },

    resolveEmployeeIdentityReview(payload = {}) {
        if (String(payload.reviewId).startsWith('existing-pair:')) {
            const [,left,right] = String(payload.reviewId).split(':');
            const a = all('SELECT * FROM employees WHERE id=?',[Number(left)])[0];
            const b = all('SELECT * FROM employees WHERE id=?',[Number(right)])[0];
            if (!a || !b || !possibleSamePerson(a,b) || codeKey(a.employee_code) === codeKey(b.employee_code) || pairKey(a.id,b.id) !== payload.reviewId) throw new Error('This saved identity pair is no longer available. Refresh and try again.');
            if (!['Same Employee','Different Employees'].includes(payload.resolution)) throw new Error('Choose a resolution.');
            if (scalar("SELECT id FROM employee_identity_reviews WHERE review_key=? AND status='Resolved'",[payload.reviewId])) throw new Error('This pair is already resolved.');
            const target = Number(payload.employeeId) === Number(a.id) ? a : Number(payload.employeeId) === Number(b.id) ? b : null;
            if (payload.resolution === 'Same Employee' && !target) throw new Error('Select the employee code to keep.');
            const source = target?.id === a.id ? b : a;
            const targetCode = target?.employee_code || a.employee_code;
            db.run('BEGIN TRANSACTION');
            try {
                if (payload.resolution === 'Same Employee') {
                    if (owners(a.employee_code).length !== 1 || owners(b.employee_code).length !== 1) throw new Error('An ambiguous duplicate code must be resolved before merging.');
                    // Keep every distribution and decision ID, with no speculative deduplication.
                    moveCode(source.employee_code,target.employee_code,source.id,target.id);
                    db.run('UPDATE employee_code_aliases SET employee_id=? WHERE employee_id=?',[target.id,source.id]);
                    db.run('DELETE FROM employees WHERE id=?',[source.id]);
                    addAlias(source.employee_code,target.id);
                    db.run(`UPDATE employees SET father_name=COALESCE(NULLIF(father_name,''),?), mobile_number=COALESCE(NULLIF(mobile_number,''),?), designation=COALESCE(NULLIF(designation,''),?), unit=COALESCE(NULLIF(unit,''),?), godown=COALESCE(NULLIF(godown,''),?), updated_at=? WHERE id=?`,[source.father_name || '',source.mobile_number || '',source.designation || '',source.unit || '',source.godown || '',now(),target.id]);
                }
                const snapshot = { incoming_employee: b, existing_employee: a, resolution_employee_code: targetCode, existing_pair: true };
                db.run(`INSERT INTO employee_identity_reviews (review_key,incoming_code,candidate_employee_ids,incoming_payload,status,resolution,reason,created_at,resolved_at) VALUES (?,?,?,?, 'Resolved',?,?,?,?)`,[payload.reviewId,b.employee_code,JSON.stringify([a.id,b.id]),JSON.stringify(snapshot),payload.resolution,'Saved identity pair reviewed',now(),now()]);
                db.run('COMMIT');
            } catch (error) { db.run('ROLLBACK'); throw error; }
            audit('Saved Employee Identity Reviewed',`${a.employee_code} and ${b.employee_code}: ${payload.resolution}; retained ${targetCode}`,{ entityType:'Employee',entityId:targetCode,oldValue:{a,b} });
            save();
            return { employeeCode:targetCode,reviewId:payload.reviewId,resolution:payload.resolution };
        }
        const reviewId = Number(payload.reviewId);
        const resolution = payload.resolution;
        if (!['Same Employee', 'Different Employees'].includes(resolution)) throw new Error('Choose Same Employee or Different Employees.');
        const review = all("SELECT * FROM employee_identity_reviews WHERE id = ? AND status = 'Pending'", [reviewId])[0];
        if (!review) throw new Error('This identity review is no longer pending. Refresh and try again.');
        const incoming = JSON.parse(review.incoming_payload || '{}');
        const sourceCode = String(incoming.incoming_employee?.employee_code || review.incoming_code || '').trim();
        let employee = null;
        let assignedCode = sourceCode;
        if (resolution === 'Same Employee') {
            const candidateId = Number(payload.employeeId || JSON.parse(review.candidate_employee_ids || '[]')[0]);
            if (!JSON.parse(review.candidate_employee_ids || '[]').map(Number).includes(candidateId)) throw new Error('Select an employee from the listed identity matches.');
            employee = all('SELECT * FROM employees WHERE id = ?', [candidateId])[0];
            if (!employee) throw new Error('The selected existing employee no longer exists.');
            assignedCode = employee.employee_code;
            if (owners(assignedCode).length !== 1 || owners(sourceCode).length > 1) throw new Error('This code has multiple saved owners. Resolve the original data before linking.');
            const codeOwner = owners(sourceCode)[0];
            const aliasOwner = aliasOwners(sourceCode).map(a => ({id:a.employee_id}))[0];
            if ((codeOwner && Number(codeOwner.id) !== candidateId) || (aliasOwner && Number(aliasOwner.id) !== candidateId)) {
                throw new Error(`Employee code ${sourceCode} is already assigned to another identity. Resolve that code conflict explicitly before linking.`);
            }
        } else {
            const codeOwner = owners(sourceCode)[0];
            const aliasOwner = all('SELECT employee_id AS id FROM employee_code_aliases WHERE upper(trim(alias_code)) = upper(trim(?))', [sourceCode])[0];
            const collision = codeOwner || aliasOwner;
            if (collision) {
                assignedCode = String(payload.newEmployeeCode || '').trim();
                if (!assignedCode) throw new Error('This employee code is already assigned. Enter a distinct employee code for the incoming employee.');
                if (!validCode(assignedCode)) throw new Error('Enter a valid employee code, not a placeholder value.');
                const requestedOwner = owners(assignedCode)[0];
                const requestedAliasOwner = aliasOwners(assignedCode).map(a => ({id:a.employee_id}))[0];
                if (requestedOwner || requestedAliasOwner) throw new Error(`Employee code ${assignedCode} is already assigned. Enter a different code.`);
            } else {
                assignedCode = sourceCode || nextGeneratedCode(all);
            }
            const incomingEmployee = incoming.incoming_employee || {};
            employee = { ...incomingEmployee, employee_code: assignedCode, imported_employee_code: '', status: 'Active' };
            if (collision) {
                const alreadyImported = (incoming.incoming_issues || []).some((issue) => {
                    const issueImportId = Number(issue._import_id || review.import_id || 0);
                    if (!issueImportId) return false;
                    return Boolean(scalar(`SELECT id FROM uniform_issues WHERE import_id = ? AND source_row = ?
                        AND source_sheet = ? AND employee_code = ? AND lower(trim(item_name)) = lower(trim(?))
                        AND quantity = ? AND COALESCE(issue_month, -1) = COALESCE(?, -1)
                        AND COALESCE(issue_year, -1) = COALESCE(?, -1)
                        AND trim(COALESCE(issue_period_label, '')) = trim(COALESCE(?, '')) LIMIT 1`, [
                        issueImportId, Number(issue.source_row || 0), issue.source_sheet || '', sourceCode, issue.item_name || '',
                        Number(issue.quantity || 0), issue.issue_month, issue.issue_year, issue.issue_period_label || '',
                    ]));
                });
                if (alreadyImported) throw new Error('One or more incoming distributions are already saved under the conflicting employee code. They were left untouched to prevent double counting; resolve the existing distribution identity explicitly before assigning a different code.');
            }
        }

        const timestamp = now();
        let duplicateDistributionsSkipped = 0;
        db.run('BEGIN TRANSACTION');
        try {
            if (resolution === 'Different Employees') {
                const requestedOwner = owners(assignedCode)[0];
                const requestedAliasOwner = aliasOwners(assignedCode).map(a => ({id:a.employee_id}))[0];
                if (requestedOwner || requestedAliasOwner) throw new Error(`Employee code ${assignedCode} is already assigned. Enter a different code.`);
                db.run(`INSERT INTO employees (employee_code, imported_employee_code, employee_name, father_name, unit, godown, mobile_number, designation, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [employee.employee_code, employee.imported_employee_code || '', employee.employee_name || '', employee.father_name || '', employee.unit || '', employee.godown || '', employee.mobile_number || '', employee.designation || '', 'Active', timestamp, timestamp]);
                employee.id = Number(scalar('SELECT last_insert_rowid()'));
                for (const candidateId of JSON.parse(review.candidate_employee_ids || '[]').map(Number)) {
                    const candidate = all('SELECT * FROM employees WHERE id=?',[candidateId])[0];
                    if (!candidate || !possibleSamePerson(candidate,employee)) continue;
                    const key = pairKey(candidate.id,employee.id);
                    if (scalar("SELECT id FROM employee_identity_reviews WHERE review_key=? AND status='Resolved'",[key])) continue;
                    const snapshot = { existing_employee:candidate,incoming_employee:employee,resolution_employee_code:assignedCode,existing_pair:true };
                    db.run(`INSERT INTO employee_identity_reviews (review_key,incoming_code,candidate_employee_ids,incoming_payload,status,resolution,reason,created_at,resolved_at) VALUES (?,?,?,?, 'Resolved','Different Employees',?,?,?)`,[key,sourceCode,JSON.stringify([candidate.id,employee.id]),JSON.stringify(snapshot),'Separate identities confirmed during import review',timestamp,timestamp]);
                }
            } else if (sourceCode && codeKey(sourceCode) !== codeKey(employee.employee_code)) {
                addAlias(sourceCode, Number(employee.id));
            }

            const issueStmt = db.prepare(`INSERT INTO uniform_issues (import_id, employee_code, employee_name, unit, godown, item_name, quantity, issue_month, issue_year, issue_period_label, source_sheet, source_row, issued_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
            try {
                for (const issue of incoming.incoming_issues || []) {
                    const duplicate = scalar(`SELECT u.id FROM uniform_issues u LEFT JOIN imports prior ON prior.id=u.import_id
                        LEFT JOIN imports incomingImport ON incomingImport.id=?
                        WHERE u.employee_code=? AND u.source_row=? AND u.source_sheet=?
                          AND (u.import_id=? OR (incomingImport.import_hash IS NOT NULL AND prior.import_hash=incomingImport.import_hash))
                          AND lower(trim(u.item_name))=lower(trim(?)) AND u.quantity=?
                          AND COALESCE(u.issue_month,-1)=COALESCE(?,-1) AND COALESCE(u.issue_year,-1)=COALESCE(?,-1)
                          AND trim(COALESCE(u.unit,''))=trim(COALESCE(?,'')) AND trim(COALESCE(u.godown,''))=trim(COALESCE(?, '')) LIMIT 1`,
                          [issue._import_id || review.import_id || null, assignedCode, Number(issue.source_row || 0), issue.source_sheet || '', issue._import_id || review.import_id || null, issue.item_name || '', Number(issue.quantity || 0), issue.issue_month, issue.issue_year, issue.unit || '', issue.godown || '']);
                    if (duplicate) { duplicateDistributionsSkipped += 1; continue; }
                    const issueEmployeeName = resolution === 'Same Employee' ? employee.employee_name : (issue.employee_name || employee.employee_name || '');
                    issueStmt.run([issue._import_id || review.import_id || null, assignedCode, issueEmployeeName, issue.unit || '', issue.godown || '', issue.item_name, Number(issue.quantity || 0), issue.issue_month || null, issue.issue_year || null, issue.issue_period_label || '', issue.source_sheet || '', Number(issue.source_row || 0), timestamp]);
                }
            } finally { issueStmt.free(); }
            incoming.resolution_employee_code = assignedCode;
            db.run("UPDATE employee_identity_reviews SET incoming_payload = ?, status = 'Resolved', resolution = ?, resolved_at = ? WHERE id = ? AND status = 'Pending'", [JSON.stringify(incoming), resolution, timestamp, reviewId]);
            db.run('COMMIT');
        } catch (error) {
            db.run('ROLLBACK');
            throw error;
        }
        audit('Employee Identity Review Resolved', `Identity case #${reviewId}: ${resolution}; incoming code ${sourceCode} assigned to ${assignedCode}; ${duplicateDistributionsSkipped} exact existing distribution row(s) skipped.`, { entityType: 'Employee Identity Review', entityId: reviewId, remarks: incoming.reason || '' });
        save();
        return { employeeCode: assignedCode, reviewId, resolution, duplicateDistributionsSkipped };
    },
    
    bulkUpsertEmployees(employees) {
        if (!employees || !employees.length) return { inserted: 0, updated: 0 };
        let inserted = 0;
        let updated = 0;
        const timestamp = now();
        const currentByCode = new Map();
        for (const e of all("SELECT * FROM employees")) {
            const key = codeKey(e.employee_code); const list = currentByCode.get(key) || [];
            list.push(e); currentByCode.set(key,list);
        }
        const aliases = new Map(all("SELECT * FROM employee_code_aliases").map(a => [codeKey(a.alias_code),a]));
        db.run("BEGIN TRANSACTION");
        const insertStmt = db.prepare(
            `INSERT INTO employees (
                employee_code, imported_employee_code, employee_name, father_name, 
                unit, godown, mobile_number, designation, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const updateStmt = db.prepare(
            `UPDATE employees SET 
                imported_employee_code=COALESCE(NULLIF(?,''),imported_employee_code), employee_name=COALESCE(NULLIF(?,''),employee_name), father_name=COALESCE(NULLIF(?,''),father_name), unit=COALESCE(NULLIF(?,''),unit),
                godown=COALESCE(NULLIF(?,''),godown), mobile_number=COALESCE(NULLIF(?,''),mobile_number), designation=COALESCE(NULLIF(?,''),designation), status=?, updated_at=?
            WHERE employee_code=?`
        );
        
        try {
            employees.forEach(emp => {
                const key = codeKey(emp.employee_code);
                const matched = currentByCode.get(key) || [];
                if (!validCode(emp.employee_code)) throw new Error("A valid employee code is required.");
                if (matched.length > 1) throw new Error("Ambiguous employee code: resolve the existing identities first.");
                const existing = matched[0];
                if (existing && identityConflicts(existing,emp).length) throw new Error("Employee identity conflict must be reviewed before import: " + emp.employee_code);
                if (aliases.has(key) && (!existing || Number(aliases.get(key).employee_id) !== Number(existing.id))) throw new Error("Employee code is reserved as an identity alias: " + emp.employee_code);
                if (existing) {
                    updateStmt.run([
                        emp.imported_employee_code || "",
                        emp.employee_name || "",
                        emp.father_name || "",
                        emp.unit || "",
                        emp.godown || "",
                        emp.mobile_number || "",
                        emp.designation || "",
                        emp.status || "Active",
                        timestamp,
                        existing.employee_code
                    ]);
                    for (const field of ["employee_name","father_name","mobile_number","unit","godown","designation"]) if (emp[field]) existing[field] = emp[field];
                    updated += 1;
                } else {
                    insertStmt.run([
                        emp.employee_code || "",
                        emp.imported_employee_code || "",
                        emp.employee_name || "",
                        emp.father_name || "",
                        emp.unit || "",
                        emp.godown || "",
                        emp.mobile_number || "",
                        emp.designation || "",
                        emp.status || "Active",
                        timestamp,
                        timestamp
                    ]);
                    currentByCode.set(key,[{...emp,id:Number(scalar("SELECT last_insert_rowid()"))}]);
                    inserted += 1;
                }
            });
            db.run("COMMIT");
        } catch (error) {
            db.run("ROLLBACK");
            throw error;
        } finally {
            insertStmt.free();
            updateStmt.free();
        }
        
        if (inserted > 0 || updated > 0) {
            save();
        }
        
        return { inserted, updated };
    },

    updateEmployee(employee) {
        const oldCode = String(employee.original_employee_code || employee.employee_code || '').trim();
        const newCode = String(employee.employee_code || '').trim();
        if (!validCode(newCode)) throw new Error('Enter a valid, non-placeholder employee code.');
        const matches = owners(oldCode);
        if (matches.length !== 1) throw new Error('Employee code is missing or ambiguous. Refresh and resolve identity conflicts first.');
        const current = matches[0];
        if (owners(newCode).some(e => e.id !== current.id) || aliasOwners(newCode).some(a => Number(a.employee_id) !== Number(current.id))) throw new Error('This Employee Code already belongs to another employee.');
        const unit = String(employee.unit ?? current.unit ?? '').trim();
        if (employee.fill_missing_unit && !unit) throw new Error('Select the correct unit first.');
        db.run('BEGIN TRANSACTION');
        try {
            db.run(`UPDATE employees SET employee_code=?, employee_name=?, father_name=?, unit=?, godown=?, mobile_number=?, designation=?, status=?, updated_at=? WHERE id=?`,
                [newCode,employee.employee_name ?? current.employee_name,employee.father_name ?? current.father_name ?? '',unit,employee.godown ?? current.godown ?? '',employee.mobile_number ?? current.mobile_number ?? '',employee.designation ?? current.designation ?? '',employee.status ?? current.status ?? 'Active',now(),current.id]);
            if (current.employee_code !== newCode) {
                // Returning to an alias of this same employee is safe; it becomes canonical.
                for (const alias of aliasOwners(newCode)) db.run('DELETE FROM employee_code_aliases WHERE id=?',[alias.id]);
                moveCode(current.employee_code,newCode,current.id,current.id);
                if (codeKey(current.employee_code) !== codeKey(newCode)) addAlias(current.employee_code,current.id);
            }
            if (employee.fill_missing_unit) fillMissingUnits(newCode,unit);
            db.run('COMMIT');
        } catch (error) { db.run('ROLLBACK'); throw error; }
        audit('Employee Edited',`${newCode} - ${employee.employee_name ?? current.employee_name}`,{entityType:'Employee',entityId:newCode,oldValue:current,remarks:current.employee_code !== newCode ? `Code changed from ${current.employee_code} to ${newCode}` : employee.fill_missing_unit ? 'Confirmed missing distribution unit assigned' : null});
        save();
    },

    deleteEmployee(employeeCode) {
        const matched = owners(employeeCode);
        if (matched.length > 1) throw new Error("Ambiguous employee code; resolve identities before deletion.");
        const existing = matched[0];
        if (!existing) throw new Error(`Employee ${employeeCode} was not found.`);
        
        db.run("BEGIN TRANSACTION");
        try {
            db.run("DELETE FROM employee_code_aliases WHERE employee_id = (SELECT id FROM employees WHERE employee_code = ?)", [employeeCode]);
            db.run("DELETE FROM employees WHERE employee_code = ?", [employeeCode]);
            db.run("DELETE FROM uniform_issues WHERE employee_code = ?", [employeeCode]);
            db.run("DELETE FROM review_queue WHERE employee_code = ?", [employeeCode]);
            db.run("DELETE FROM review_queue_items WHERE employee_code = ?", [employeeCode]);
            db.run("DELETE FROM payroll_batch_records WHERE employee_code = ?", [employeeCode]);
            db.run("DELETE FROM salary_deductions WHERE employee_code = ?", [employeeCode]);
            db.run("DELETE FROM waive_records WHERE employee_code = ?", [employeeCode]);
            db.run("DELETE FROM review_decisions WHERE employee_code = ?", [employeeCode]);
            db.run("DELETE FROM recovery_records WHERE employee_code = ?", [employeeCode]);
            db.run("COMMIT");
        } catch (err) {
            db.run("ROLLBACK");
            throw err;
        }

        audit("Employee Deleted", `${existing.employee_code} - ${existing.employee_name}`, {
            entityType: "Employee",
            entityId: employeeCode,
            oldValue: existing,
        });
        save();
    }
    });
};
