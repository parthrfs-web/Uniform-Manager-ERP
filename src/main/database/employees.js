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

module.exports = ({ db, scalar, all, save, audit, now, normalizeLabel, isIgnoredIssueItemName, classifyReviewReason, extractAmount, generateDeductionPdf }) => ({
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
            WHERE status = 'Resolved' AND resolution IN ('Same Employee', 'Different Employees') ORDER BY id DESC`)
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
            const candidates = candidateIds.map((id) => {
                const employee = all('SELECT * FROM employees WHERE id = ?', [id])[0];
                if (!employee) return null;
                employee.distribution_history = all(`SELECT u.item_name, u.quantity, u.unit, u.godown, u.issue_period_label, u.issue_month, u.issue_year, u.source_sheet, u.source_row, u.issued_at, u.import_id, p.actual_price, (u.quantity * COALESCE(p.actual_price, 0)) AS current_amount
                    FROM uniform_issues u LEFT JOIN actual_item_prices p ON lower(trim(p.item_name)) = lower(trim(u.item_name))
                    WHERE u.employee_code = ? ORDER BY COALESCE(u.issue_year, 9999), COALESCE(u.issue_month, 99), u.issued_at, u.id`, [employee.employee_code]);
                employee.distribution_name_history = all(`SELECT employee_name, COUNT(*) AS record_count
                    FROM uniform_issues WHERE employee_code = ? AND trim(COALESCE(employee_name, '')) <> ''
                    GROUP BY lower(trim(employee_name)) ORDER BY record_count DESC, employee_name`, [employee.employee_code]);
                employee.unit_history = all(`SELECT unit, MIN(issued_at) AS first_seen, MAX(issued_at) AS last_seen, COUNT(*) AS distribution_rows
                    FROM uniform_issues WHERE employee_code = ? AND trim(COALESCE(unit, '')) <> '' GROUP BY unit ORDER BY last_seen DESC`, [employee.employee_code]);
                return employee;
            }).filter(Boolean);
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
            const codeOwner = sourceCode ? all('SELECT id, employee_code, employee_name FROM employees WHERE upper(trim(employee_code)) = upper(trim(?))', [sourceCode])[0] : null;
            const aliasOwner = sourceCode ? all(`SELECT e.id, e.employee_code, e.employee_name FROM employee_code_aliases a JOIN employees e ON e.id = a.employee_id WHERE upper(trim(a.alias_code)) = upper(trim(?))`, [sourceCode])[0] : null;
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
                    AND upper(trim(r.incoming_code)) = upper(trim(e.employee_code))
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
        return [...importedReviews, ...historicalReviews];
    },

    createEmployeeIdentityReviews(cases = [], importId = null) {
        if (!Array.isArray(cases) || !cases.length) return 0;
        db.run('BEGIN TRANSACTION');
        try {
            for (const identityCase of cases) {
                const incoming = { ...identityCase, incoming_issues: (identityCase.incoming_issues || []).map((issue) => ({ ...issue, _import_id: importId })) };
                const existing = all("SELECT * FROM employee_identity_reviews WHERE review_key = ? AND status = 'Pending'", [identityCase.review_key])[0];
                if (existing) {
                    const stored = JSON.parse(existing.incoming_payload || '{}');
                    const seen = new Set((stored.incoming_issues || []).map((issue) => `${issue._import_id}|${issue.source_row}|${issue.item_name}|${issue.issue_period_label}`));
                    for (const issue of incoming.incoming_issues) {
                        const key = `${issue._import_id}|${issue.source_row}|${issue.item_name}|${issue.issue_period_label}`;
                        if (!seen.has(key)) { stored.incoming_issues.push(issue); seen.add(key); }
                    }
                    stored.incoming_rows = [...(stored.incoming_rows || []), ...(incoming.incoming_rows || [])];
                    db.run('UPDATE employee_identity_reviews SET incoming_payload = ? WHERE id = ?', [JSON.stringify(stored), existing.id]);
                } else {
                    db.run(`INSERT INTO employee_identity_reviews (review_key, incoming_code, candidate_employee_ids, incoming_payload, import_id, status, reason, created_at)
                        VALUES (?, ?, ?, ?, ?, 'Pending', ?, ?)`, [identityCase.review_key, identityCase.incoming_employee?.employee_code || '', JSON.stringify(identityCase.candidate_employee_ids || []), JSON.stringify(incoming), importId, identityCase.reason || '', now()]);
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
            const codeOwner = all('SELECT id FROM employees WHERE upper(trim(employee_code)) = upper(trim(?))', [sourceCode])[0];
            const aliasOwner = all(`SELECT employee_id AS id FROM employee_code_aliases WHERE upper(trim(alias_code)) = upper(trim(?))`, [sourceCode])[0];
            if ((codeOwner && Number(codeOwner.id) !== candidateId) || (aliasOwner && Number(aliasOwner.id) !== candidateId)) {
                throw new Error(`Employee code ${sourceCode} is already assigned to another identity. Resolve that code conflict explicitly before linking.`);
            }
        } else {
            const codeOwner = all('SELECT id FROM employees WHERE upper(trim(employee_code)) = upper(trim(?))', [sourceCode])[0];
            const aliasOwner = all('SELECT employee_id AS id FROM employee_code_aliases WHERE upper(trim(alias_code)) = upper(trim(?))', [sourceCode])[0];
            const collision = codeOwner || aliasOwner;
            if (collision) {
                assignedCode = String(payload.newEmployeeCode || '').trim();
                if (!assignedCode) throw new Error('This employee code is already assigned. Enter a distinct employee code for the incoming employee.');
                if (['NEW', 'LEFT', 'LIFT', 'BLANK'].includes(assignedCode.toUpperCase())) throw new Error('Enter a valid employee code, not a placeholder value.');
                const requestedOwner = all('SELECT id FROM employees WHERE upper(trim(employee_code)) = upper(trim(?))', [assignedCode])[0];
                const requestedAliasOwner = all('SELECT employee_id AS id FROM employee_code_aliases WHERE upper(trim(alias_code)) = upper(trim(?))', [assignedCode])[0];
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
                const requestedOwner = all('SELECT id FROM employees WHERE upper(trim(employee_code)) = upper(trim(?))', [assignedCode])[0];
                const requestedAliasOwner = all('SELECT employee_id AS id FROM employee_code_aliases WHERE upper(trim(alias_code)) = upper(trim(?))', [assignedCode])[0];
                if (requestedOwner || requestedAliasOwner) throw new Error(`Employee code ${assignedCode} is already assigned. Enter a different code.`);
                db.run(`INSERT INTO employees (employee_code, imported_employee_code, employee_name, father_name, unit, godown, mobile_number, designation, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [employee.employee_code, employee.imported_employee_code || '', employee.employee_name || '', employee.father_name || '', employee.unit || '', employee.godown || '', employee.mobile_number || '', employee.designation || '', 'Active', timestamp, timestamp]);
                employee.id = Number(scalar('SELECT last_insert_rowid()'));
            } else if (sourceCode && sourceCode.toUpperCase() !== String(employee.employee_code).toUpperCase()) {
                db.run('INSERT INTO employee_code_aliases (alias_code, employee_id, created_at) VALUES (?, ?, ?)', [sourceCode, Number(employee.id), timestamp]);
            }

            const issueStmt = db.prepare(`INSERT INTO uniform_issues (import_id, employee_code, employee_name, unit, godown, item_name, quantity, issue_month, issue_year, issue_period_label, source_sheet, source_row, issued_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
            try {
                for (const issue of incoming.incoming_issues || []) {
                    const duplicate = scalar(`SELECT id FROM uniform_issues
                        WHERE employee_code = ?
                          AND lower(trim(item_name)) = lower(trim(?))
                          AND COALESCE(issue_month, -1) = COALESCE(?, -1)
                          AND COALESCE(issue_year, -1) = COALESCE(?, -1)
                          AND trim(COALESCE(issue_period_label, '')) = trim(COALESCE(?, ''))
                          AND trim(COALESCE(unit, '')) = trim(COALESCE(?, ''))
                          AND trim(COALESCE(godown, '')) = trim(COALESCE(?, ''))
                          AND quantity = ? LIMIT 1`, [assignedCode, issue.item_name || '', issue.issue_month, issue.issue_year, issue.issue_period_label || '', issue.unit || '', issue.godown || '', Number(issue.quantity || 0)]);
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
        
        db.run("BEGIN TRANSACTION");
        const insertStmt = db.prepare(
            `INSERT INTO employees (
                employee_code, imported_employee_code, employee_name, father_name, 
                unit, godown, mobile_number, designation, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const updateStmt = db.prepare(
            `UPDATE employees SET 
                imported_employee_code=?, employee_name=?, father_name=?, unit=?, 
                godown=?, mobile_number=?, designation=?, status=?, updated_at=? 
            WHERE employee_code=?`
        );
        
        try {
            employees.forEach(emp => {
                const existing = scalar("SELECT id FROM employees WHERE employee_code = ?", [emp.employee_code]);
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
                        emp.employee_code
                    ]);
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
      const oldCode = employee.original_employee_code || employee.employee_code;
      const newCode = String(employee.employee_code).trim();

      // NEW REQUIREMENT: Validate uniqueness if the code is being changed
      if (oldCode !== newCode) {
          const existing = scalar(
              "SELECT id FROM employees WHERE upper(trim(employee_code)) = upper(trim(?))",
              [newCode]
          );
          if (existing) {
              throw new Error("This Employee Code already exists. Please enter a unique Employee Code.");
          }
          const aliasOwner = scalar("SELECT employee_id FROM employee_code_aliases WHERE upper(trim(alias_code)) = upper(trim(?))", [newCode]);
          const currentEmployee = scalar("SELECT id FROM employees WHERE employee_code = ?", [oldCode]);
          if (aliasOwner && Number(aliasOwner) !== Number(currentEmployee)) {
              throw new Error("This Employee Code is already linked to another employee identity.");
          }
      }

      db.run("BEGIN TRANSACTION");
      try {
          // 1. Update the primary employee record
          db.run(
              `UPDATE employees SET employee_code=?, employee_name=?, father_name=?, unit=?, godown=?, mobile_number=?, designation=?, status=?, updated_at=? WHERE employee_code=?`,
              [newCode, employee.employee_name, employee.father_name || "", employee.unit || "", employee.godown || "", employee.mobile_number || "", employee.designation || "", employee.status || "Active", now(), oldCode]
          );

          // 2. Cascade update across all referenced tables if the code changed
          if (oldCode !== newCode) {
              db.run(`UPDATE uniform_issues SET employee_code=? WHERE employee_code=?`, [newCode, oldCode]);
              db.run(`UPDATE review_queue SET employee_code=? WHERE employee_code=?`, [newCode, oldCode]);
              db.run(`UPDATE review_queue_items SET employee_code=? WHERE employee_code=?`, [newCode, oldCode]);
              db.run(`UPDATE payroll_batch_records SET employee_code=? WHERE employee_code=?`, [newCode, oldCode]);
              db.run(`UPDATE salary_deductions SET employee_code=? WHERE employee_code=?`, [newCode, oldCode]);
              db.run(`UPDATE waive_records SET employee_code=? WHERE employee_code=?`, [newCode, oldCode]);
              db.run(`UPDATE review_decisions SET employee_code=? WHERE employee_code=?`, [newCode, oldCode]);
              db.run(`UPDATE recovery_records SET employee_code=? WHERE employee_code=?`, [newCode, oldCode]);
          }

          db.run("COMMIT");
      } catch (err) {
          db.run("ROLLBACK");
          throw err;
      }
      
      audit("Employee Edited", `${newCode} - ${employee.employee_name}`, {
        entityType: "Employee",
        entityId: newCode,
        remarks: oldCode !== newCode ? `Code changed from ${oldCode} to ${newCode}` : null
      });
      save();
    },

    deleteEmployee(employeeCode) {
        const existing = all("SELECT * FROM employees WHERE employee_code = ?", [employeeCode])[0];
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
