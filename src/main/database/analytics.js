const { getPayrollRecords, deductedIssueAllocationsSql } = require('./payroll-records');
const { actualRateSql, policyRateSql } = require('./deduction-rates');
module.exports = ({ db, scalar, all }) => {

    db.run("CREATE INDEX IF NOT EXISTS idx_analytics_issues_period ON uniform_issues(issue_year, issue_month)");
    db.run("CREATE INDEX IF NOT EXISTS idx_analytics_issues_employee ON uniform_issues(employee_code)");
    db.run("CREATE INDEX IF NOT EXISTS idx_analytics_issues_unit ON uniform_issues(unit)");
    db.run("CREATE INDEX IF NOT EXISTS idx_analytics_issues_item ON uniform_issues(item_name)");

    function buildBaseFilter(filters) {
        let where = "WHERE ui.quantity > 0";
        const params = [];

        if (filters.fy) {
            where += " AND ui.issue_year = ?";
            params.push(Number(filters.fy));
        }
        if (filters.month) {
            where += " AND ui.issue_month = ?";
            params.push(Number(filters.month));
        }
        if (filters.unit) {
            where += " AND lower(ui.unit) = lower(?)";
            params.push(filters.unit);
        }
        if (filters.employee) {
            where += " AND ui.employee_code = ?";
            params.push(filters.employee);
        }
        if (filters.item) {
            where += " AND lower(ui.item_name) = lower(?)";
            params.push(filters.item);
        }
        
        // One row per issued transaction, regardless of inventory sizes or allocation splits.
        const joinReviewQueue = `
            LEFT JOIN (
                SELECT uniform_issue_id, MIN(id) AS id, SUM(quantity) AS quantity,
                    SUM(deducted_quantity) AS deducted_quantity, SUM(waived_quantity) AS waived_quantity,
                    SUM(held_quantity) AS held_quantity, MAX(remarks) AS remarks,
                    CASE WHEN SUM(quantity - deducted_quantity - waived_quantity - held_quantity) > 0
                         THEN 'Pending' ELSE 'Completed' END AS decision
                FROM review_queue_items WHERE COALESCE(is_active, 1) = 1 GROUP BY uniform_issue_id
            ) rqi ON ui.id = rqi.uniform_issue_id
        `;

        if (filters.decisionStatus && filters.decisionStatus !== 'All') {
            if (filters.decisionStatus === 'OK') {
                where += " AND rqi.id IS NULL";
            } else {
                const allocationField = { Deduct: 'deducted_quantity', Waive: 'waived_quantity', Hold: 'held_quantity' }[filters.decisionStatus];
                if (allocationField) where += ` AND COALESCE(rqi.${allocationField}, 0) > 0`;
                else { where += " AND rqi.decision = ?"; params.push(filters.decisionStatus); }
            }
        }

        return { where, params, joinReviewQueue };
    }

    // Distribution value is a current valuation, not an approved salary deduction.
    const issueRate = `COALESCE(${actualRateSql('ui.item_name')}, ${policyRateSql('ui.unit', 'ui.item_name')},
        (SELECT MAX(itm.cost) FROM uniform_items itm WHERE lower(trim(itm.item_name)) = lower(trim(ui.item_name))), 0)`;

    function getSummaryCards(whereClause, params, joinClause, decisionRegister) {
        const query = `
            SELECT 
                COUNT(DISTINCT ui.employee_code) AS total_employees,
                COUNT(DISTINCT ui.unit) AS total_units,
                COUNT(DISTINCT ui.item_name) AS total_items_issued,
                SUM(ui.quantity) AS total_quantity_issued,
                COUNT(ui.id) AS total_transactions,
                SUM(ui.quantity * ${issueRate}) AS total_distribution_cost,
                
                SUM(COALESCE(rqi.waived_quantity, 0) * ${issueRate}) AS total_waived_amount,
                SUM(COALESCE(rqi.held_quantity, 0) * ${issueRate}) AS total_held_amount,
                SUM(CASE WHEN rqi.id IS NOT NULL THEN MAX(0, rqi.quantity - rqi.deducted_quantity - rqi.waived_quantity - rqi.held_quantity) ELSE 0 END) AS pending_qty_count,
                SUM(CASE WHEN rqi.deducted_quantity > 0 THEN 1 ELSE 0 END) AS deduction_count,
                SUM(CASE WHEN rqi.waived_quantity > 0 THEN 1 ELSE 0 END) AS waiver_count,
                SUM(CASE WHEN rqi.held_quantity > 0 THEN 1 ELSE 0 END) AS hold_count
            FROM uniform_issues ui
            ${joinClause}
            ${whereClause}
        `;
        const result = all(query, params)[0] || {};
        // Payroll recovery is scoped by the same parent period as Deduction Report.
        result.total_recovery_amount = Number(decisionRegister.reduce((sum, row) => sum + row.deduction_amount, 0).toFixed(2));
        result.deduction_count = decisionRegister.filter(row => row.decision === 'Deduct').length;
        result.waiver_count = decisionRegister.filter(row => row.decision === 'Waive').length;
        result.hold_count = decisionRegister.filter(row => row.decision === 'Hold').length;
        result.average_issue_per_employee = result.total_employees > 0 ? (result.total_quantity_issued / result.total_employees) : 0;
        return result;
    }

    function getDetailedTable(whereClause, params, joinClause) {
        const query = `
            SELECT 
                ui.employee_code,
                ui.employee_name,
                ui.unit,
                ui.item_name,
                ui.quantity,
                ${issueRate} AS rate,
                (ui.quantity * ${issueRate}) AS amount,
                COALESCE(approved.amount, 0) AS deduction_amount,
                ui.issued_at,
                ui.issue_year AS financial_year,
                ui.issue_month,
                CASE WHEN rqi.id IS NULL THEN 'OK' WHEN rqi.deducted_quantity > 0 AND rqi.waived_quantity + rqi.held_quantity = 0 THEN 'Deduct' WHEN rqi.waived_quantity > 0 AND rqi.deducted_quantity + rqi.held_quantity = 0 THEN 'Waive' WHEN rqi.held_quantity > 0 AND rqi.deducted_quantity + rqi.waived_quantity = 0 THEN 'Hold' WHEN rqi.deducted_quantity + rqi.waived_quantity + rqi.held_quantity > 0 THEN 'Completed' ELSE 'Pending' END AS decision_status,
                rqi.remarks
            FROM uniform_issues ui
            ${joinClause}
            LEFT JOIN (SELECT uniform_issue_id, SUM(amount) AS amount FROM (${deductedIssueAllocationsSql()}) GROUP BY uniform_issue_id) approved
                ON approved.uniform_issue_id = ui.id
            ${whereClause}
            ORDER BY ui.issued_at DESC, ui.id DESC
            LIMIT 5000
        `;
        return all(query, params);
    }

    function getDecisionRegister(filters) {
        // Same authoritative snapshots as Salary Deductions and Deduction Report.
        const decision = filters.decisionStatus;
        return getPayrollRecords(all, filters)
            .filter(row => !decision || decision === 'All' || row.decision === decision)
            .map(row => ({ ...row, deduction_amount: Number(row.amount || 0),
                review_date: row.reviewed_at, approved_by: row.reviewed_by }));
    }

    return {
        getDetailedDeductionReportOptions() {
            const source = `
                SELECT DISTINCT
                    CASE WHEN COALESCE(ui.issue_month, rq.issue_month) >= 4 THEN COALESCE(ui.issue_year, rq.issue_year)
                         ELSE COALESCE(ui.issue_year, rq.issue_year) - 1 END AS financial_year,
                    COALESCE(ui.issue_month, rq.issue_month) AS distribution_month,
                    COALESCE(rq.unit, e.unit, '') AS unit,
                    substr(dm.recorded_at, 1, 7) AS deduction_record_month
                FROM review_queue_items rqi
                JOIN review_queue rq ON rq.id = rqi.review_queue_id
                LEFT JOIN uniform_issues ui ON ui.id = rqi.uniform_issue_id
                LEFT JOIN employees e ON e.employee_code = rqi.employee_code
                JOIN (
                    SELECT review_id, MAX(created_at) AS recorded_at
                    FROM salary_deductions WHERE COALESCE(is_active, 1) = 1 GROUP BY review_id
                ) dm ON dm.review_id = rq.id
                WHERE COALESCE(rqi.is_active, 1) = 1 AND COALESCE(rqi.deducted_quantity, 0) > 0`;
            const rows = all(source);
            return {
                financialYears: [...new Set(rows.map((row) => Number(row.financial_year)).filter((year) => Number.isInteger(year) && year > 1900))].sort((a, b) => b - a),
                distributionMonths: [...new Set(rows.map((row) => Number(row.distribution_month)).filter((month) => Number.isInteger(month) && month >= 1 && month <= 12))].sort((a, b) => a - b),
                deductionMonths: [...new Set(rows.map((row) => row.deduction_record_month).filter(Boolean))].sort().reverse(),
                units: [...new Set(rows.map((row) => String(row.unit || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
            };
        },

        getDetailedDeductionReport(filters = {}) {
            const where = ["COALESCE(rqi.is_active, 1) = 1", "COALESCE(rqi.deducted_quantity, 0) > 0"];
            const params = [];
            const financialYear = filters.financialYear === '' || filters.financialYear === undefined ? null : Number(filters.financialYear);
            const distributionMonth = filters.distributionMonth === '' || filters.distributionMonth === undefined ? null : Number(filters.distributionMonth);
            if (financialYear !== null && Number.isInteger(financialYear)) {
                where.push("(CASE WHEN COALESCE(ui.issue_month, rq.issue_month) >= 4 THEN COALESCE(ui.issue_year, rq.issue_year) ELSE COALESCE(ui.issue_year, rq.issue_year) - 1 END) = ?");
                params.push(financialYear);
            }
            if (distributionMonth !== null && Number.isInteger(distributionMonth)) {
                where.push("CAST(COALESCE(ui.issue_month, rq.issue_month) AS INTEGER) = ?");
                params.push(distributionMonth);
            }
            if (filters.deductionMonth) {
                where.push("substr(dm.recorded_at, 1, 7) = ?");
                params.push(String(filters.deductionMonth));
            }
            if (filters.unit) {
                where.push("lower(COALESCE(rq.unit, e.unit, '')) = lower(?)");
                params.push(String(filters.unit));
            }
            if (filters.employeeCode) {
                where.push("lower(rqi.employee_code) LIKE lower(?)");
                params.push(`%${String(filters.employeeCode).trim()}%`);
            }
            if (filters.employeeName) {
                where.push("lower(COALESCE(e.employee_name, rq.employee_name, '')) LIKE lower(?)");
                params.push(`%${String(filters.employeeName).trim()}%`);
            }

            const source = all(`
                WITH item_rates AS (
                    SELECT lower(TRIM(item_name)) AS item_key, MIN(cost) AS min_cost, MAX(cost) AS max_cost,
                           COUNT(DISTINCT cost) AS cost_count
                    FROM uniform_items GROUP BY lower(TRIM(item_name))
                ), unit_limits AS (
                    SELECT lower(TRIM(unit)) AS unit_key, lower(TRIM(item_name)) AS item_key,
                           MAX(item_cost) AS item_cost, MAX(yearly_entitlement) AS yearly_entitlement
                    FROM unit_policies GROUP BY lower(TRIM(unit)), lower(TRIM(item_name))
                ), annual_limits AS (
                    SELECT lower(TRIM(item_name)) AS item_key, CAST(financial_year AS INTEGER) AS financial_year,
                           MAX(allowed_quantity) AS allowed_quantity
                    FROM annual_policies WHERE lower(trim(COALESCE(status, 'Active'))) IN ('active', 'unconfigured')
                    GROUP BY lower(TRIM(item_name)), CAST(financial_year AS INTEGER)
                ), deduction_months AS (
                    SELECT review_id, created_at AS recorded_at, status
                    FROM salary_deductions WHERE id IN (SELECT MAX(id) FROM salary_deductions WHERE COALESCE(is_active, 1) = 1 GROUP BY review_id)
                )
                SELECT
                    rq.id AS review_id,
                    rqi.uniform_issue_id,
                    rqi.employee_code,
                    COALESCE(NULLIF(e.employee_name, ''), rq.employee_name, rqi.employee_code) AS employee_name,
                    e.father_name,
                    COALESCE(rq.unit, e.unit, '') AS unit,
                    COALESCE(NULLIF(TRIM(ui.issue_period_label), ''), NULLIF(TRIM(rq.issue_period_label), ''),
                        CASE WHEN COALESCE(ui.issue_month, rq.issue_month) IS NOT NULL AND COALESCE(ui.issue_year, rq.issue_year) IS NOT NULL
                             THEN printf('%02d-%02d', COALESCE(ui.issue_month, rq.issue_month), COALESCE(ui.issue_year, rq.issue_year) % 100) ELSE '' END) AS for_month,
                    COALESCE(ui.issue_month, rq.issue_month) AS issue_month,
                    COALESCE(ui.issue_year, rq.issue_year) AS issue_year,
                    CASE WHEN COALESCE(ui.issue_month, rq.issue_month) >= 4 THEN COALESCE(ui.issue_year, rq.issue_year)
                         ELSE COALESCE(ui.issue_year, rq.issue_year) - 1 END AS financial_year,
                    rqi.item_name,
                    MAX(approved.quantity) AS quantity,
                    COALESCE(MAX(up.item_cost), MAX(rq.item_cost), MAX(itm.max_cost)) AS deduction_rate,
                    (SELECT ap.actual_price FROM actual_item_prices ap WHERE lower(trim(ap.item_name)) = lower(trim(rqi.item_name)) ORDER BY ap.updated_at DESC, ap.item_name LIMIT 1) AS actual_rate,
                    MAX(approved.amount) AS approved_amount,
                    MAX(approved.effective_rate) AS approved_rate,
                    MAX(up.yearly_entitlement) AS unit_max_supplied,
                    MAX(ap.allowed_quantity) AS annual_max_supplied,
                    MAX(dm.recorded_at) AS deduction_recorded_at,
                    MAX(dm.status) AS deduction_record_status,
                    GROUP_CONCAT(DISTINCT NULLIF(TRIM(COALESCE(NULLIF(rqi.remarks, ''), rq.remarks, '')), '')) AS remarks
                FROM review_queue_items rqi
                JOIN review_queue rq ON rq.id = rqi.review_queue_id
                LEFT JOIN uniform_issues ui ON ui.id = rqi.uniform_issue_id
                LEFT JOIN employees e ON e.employee_code = rqi.employee_code
                JOIN (${deductedIssueAllocationsSql()}) approved ON approved.review_id = rq.id AND approved.uniform_issue_id = rqi.uniform_issue_id
                LEFT JOIN item_rates itm ON itm.item_key = lower(TRIM(rqi.item_name))
                LEFT JOIN unit_limits up ON up.unit_key = lower(TRIM(COALESCE(rq.unit, e.unit, '')))
                    AND up.item_key = lower(TRIM(rqi.item_name))
                LEFT JOIN annual_limits ap ON ap.item_key = lower(TRIM(rqi.item_name))
                    AND ap.financial_year = (CASE WHEN COALESCE(ui.issue_month, rq.issue_month) >= 4 THEN COALESCE(ui.issue_year, rq.issue_year)
                         ELSE COALESCE(ui.issue_year, rq.issue_year) - 1 END)
                JOIN deduction_months dm ON dm.review_id = rq.id
                WHERE ${where.join(' AND ')}
                GROUP BY rq.id, rqi.uniform_issue_id, rqi.employee_code, e.employee_name, e.father_name,
                    COALESCE(rq.unit, e.unit, ''),
                    COALESCE(NULLIF(TRIM(ui.issue_period_label), ''), NULLIF(TRIM(rq.issue_period_label), ''),
                        CASE WHEN COALESCE(ui.issue_month, rq.issue_month) IS NOT NULL AND COALESCE(ui.issue_year, rq.issue_year) IS NOT NULL
                             THEN printf('%02d-%02d', COALESCE(ui.issue_month, rq.issue_month), COALESCE(ui.issue_year, rq.issue_year) % 100) ELSE '' END),
                    COALESCE(ui.issue_month, rq.issue_month), COALESCE(ui.issue_year, rq.issue_year), rqi.item_name
                ORDER BY rqi.employee_code,
                    CASE WHEN COALESCE(ui.issue_month, rq.issue_month) >= 4 THEN COALESCE(ui.issue_year, rq.issue_year) ELSE COALESCE(ui.issue_year, rq.issue_year) - 1 END,
                    COALESCE(ui.issue_month, rq.issue_month), rq.unit, for_month, deduction_recorded_at, lower(rqi.item_name)
            `, params);

            const templateOrder = ["lower", "upper", "pant", "shirt", "shoes 300", "shoes 530", "qrt shoes 680", "shoes 950", "shoes vikrant", "gum boots", "gum boots - steel toe", "shoes heel", "mon. cap", "whistle", "lan yard black", "belt black - vigil", "i-card dori", "i-card", "i-card cover", "pagdi", "helmet green", "helmet blue", "helmet white", "helmet yellow", "helmet v'guard", "helmet red", "dangri k9 blue", "dangri d. grey", "dangri shell", "dangri fire red", "torch", "hand gloves", "lathi", "flap star draw", "star steel", "reflector green heavy", "reflector orange", "reflector jkt -black", "googles", "lan yard white", "napkin", "black batten", "raincoat", "sweater", "winter jacket", "winter cap", "socks", "chatai", "tiffin", "ear plug", "mask doctor", "safety mask", "umbrella", "hhmd", "safari", "supervisor unif.", "computer opr staff", "bedsheet", "pillow cover", "baju bandh", "beret cap", "beret badge", "hackle", "anklet", "kamar bandh", "zalar", "scarf", "cross belt", "zari - kamarbandh", "zari - zalar", "zari - scarf", "zari - pagdi", "mosquito net", "co - uniform", "thali", "glass", "belt steel plate", "belt black - old", "vigil tshirt(sky blue)", "t-shirt grey vigil", "t-shirt q.r.t."];
            const templateRank = new Map(templateOrder.map((name, index) => [name, index]));
            const rank = (name) => templateRank.get(name.toLowerCase()) ?? templateOrder.length;
            const itemOrder = [...new Set(source.map((row) => String(row.item_name || '').trim()).filter(Boolean))]
                .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
            const modeValue = scalar("SELECT setting_value FROM app_settings WHERE setting_key = 'review_queue_calculation_mode'");
            const calculationMode = ['item_annual', 'unit_wise', 'combined'].includes(modeValue) ? modeValue : 'item_annual';
            const itemContexts = new Map(itemOrder.map((item) => [item, new Map()]));
            const rowsByKey = new Map();
            const approvedRatesByItem = new Map(itemOrder.map(item => [item, new Set()]));
            source.forEach((record) => {
                const deductionRecordMonth = record.deduction_recorded_at ? String(record.deduction_recorded_at).slice(0, 7) : '';
                const key = [record.employee_code, record.unit, record.for_month, deductionRecordMonth].join('|');
                if (!rowsByKey.has(key)) rowsByKey.set(key, {
                    employee_code: record.employee_code,
                    employee_name: record.employee_name,
                    father_name: record.father_name || '',
                    unit: record.unit || '',
                    for_month: record.for_month || '',
                    financial_year: Number(record.financial_year || 0) || null,
                    distribution_month: Number(record.issue_month || 0) || null,
                    deduction_record_month: deductionRecordMonth,
                    deduction_record_status: record.deduction_record_status || '',
                    items: {},
                    remarks: new Set(),
                    total: 0,
                });
                const row = rowsByKey.get(key);
                const qty = Number(record.quantity || 0);
                const rate = record.deduction_rate === null || record.deduction_rate === undefined ? null : Number(record.deduction_rate);
                row.items[record.item_name] = Number(row.items[record.item_name] || 0) + qty;
                row.total += Number(record.approved_amount || 0);
                if (record.remarks) row.remarks.add(record.remarks);
                if (record.approved_rate !== null && Number.isFinite(Number(record.approved_rate))) {
                    approvedRatesByItem.get(record.item_name).add(Number(Number(record.approved_rate).toFixed(2)));
                }

                const contexts = itemContexts.get(record.item_name);
                const contextKey = `${record.unit}|${record.financial_year}`;
                if (!contexts.has(contextKey)) contexts.set(contextKey, {
                    unit: record.unit || '',
                    annual: record.annual_max_supplied === null ? null : Number(record.annual_max_supplied),
                    unitLimit: record.unit_max_supplied === null ? null : Number(record.unit_max_supplied),
                    deductionRate: rate,
                    actualRate: record.actual_rate === null ? null : record.actual_rate,
                });
            });

            const unavailable = 'N/A';
            const displayValues = (values) => {
                const normalized = [...new Set(values.map((value) => {
                    if (value === null || value === undefined || value === '') return unavailable;
                    if (typeof value === 'string' && !Number.isFinite(Number(value))) return value;
                    return Number.isFinite(Number(value)) ? String(Number(value)) : unavailable;
                }))];
                if (!normalized.length) return unavailable;
                return normalized.length === 1 ? normalized[0] : 'Varies by unit';
            };
            const itemInfo = itemOrder.map((item) => {
                const contexts = [...itemContexts.get(item).values()];
                const limitValues = contexts.map((context) => calculationMode === 'item_annual'
                    ? context.annual
                    : calculationMode === 'unit_wise'
                        ? context.unitLimit
                        : `Annual: ${context.annual ?? unavailable} / Unit: ${context.unitLimit ?? unavailable}`);
                const limitDisplay = calculationMode === 'combined'
                    ? ([...new Set(limitValues)].length > 1 ? 'Varies by unit' : (limitValues[0] || unavailable))
                    : displayValues(limitValues);
                return {
                    item,
                    max_supplied_pa: limitDisplay,
                    deduction_rate: approvedRatesByItem.get(item).size > 1 ? 'Varies' : displayValues([...approvedRatesByItem.get(item)]),
                    actual_rate: displayValues(contexts.map((context) => context.actualRate)),
                    actual_price: displayValues(contexts.map((context) => context.actualRate)),
                    contexts: contexts.map((context) => ({ unit: context.unit, annual_limit: context.annual, unit_limit: context.unitLimit, deduction_rate: context.deductionRate })),
                };
            });
            const rows = [...rowsByKey.values()].map((row, index) => ({
                sr: index + 1,
                register_serial: null,
                ...row,
                deduction_month_display: row.deduction_record_month
                    ? new Date(`${row.deduction_record_month}-01T00:00:00`).toLocaleString('en-US', { month: 'short', year: '2-digit' }).replace(' ', '-')
                    : '',
                items: Object.fromEntries(itemOrder.map((item) => [item, Number(row.items[item] || 0)])),
                remarks: [...row.remarks].join("; "),
                total: Number(row.total.toFixed(2)),
            }));
            const selectedDeductionMonth = String(filters.deductionMonth || '');
            const reportTitle = selectedDeductionMonth
                ? `Deductions ${new Date(`${selectedDeductionMonth}-01T00:00:00`).toLocaleString('en-US', { month: 'short', year: '2-digit' }).replace(' ', '-')}`
                : rows.length && new Set(rows.map((row) => row.deduction_record_month).filter(Boolean)).size === 1
                    ? `Deductions ${rows.find((row) => row.deduction_record_month)?.deduction_month_display}`
                    : 'Detailed Deductions';
            return {
                reportTitle,
                items: itemOrder,
                itemInfo,
                rows,
                totalAmount: Number(rows.reduce((sum, row) => sum + row.total, 0).toFixed(2)),
                calculationMode,
                registerSerialAvailable: false,
                actualPayrollMonthAvailable: false,
            };
        },

        // =========================================================
        // STRICT PAYROLL DEDUCTION SUMMARY
        // Retrieves exclusively DEDUCT records, grouping dynamically
        // and accurately pulling historical policy costs.
        // =========================================================
        getPayrollSummaryAnalytics(filters) {
            const deductions = getPayrollRecords(all, filters || {})
                .filter(row => row.record_type === 'Deduct')
                .sort((a, b) => String(a.employee_code).localeCompare(String(b.employee_code))
                    || Number(a.issue_year) - Number(b.issue_year) || Number(a.issue_month) - Number(b.issue_month));

            // Fetch ALL Registered Inventory Items dynamically to ensure dynamic columns exist
            const allItems = all("SELECT item_name FROM uniform_items UNION SELECT item_name FROM actual_item_prices ORDER BY item_name ASC").map(r => r.item_name);
            const uniqueItems = new Set(allItems);
            
            // Group deeply by Employee + Payroll Month to flatten structure for columns
            const grouped = new Map();
            deductions.forEach(row => {
                uniqueItems.add(row.item_name); 
                
                const monthNames = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
                const mName = row.issue_month ? monthNames[Number(row.issue_month)] : '';
                
                let periodLabel = row.issue_period_label || "";
                if (!periodLabel) {
                    periodLabel = row.issue_year ? `${mName} ${row.issue_year}`.trim() : (mName || "Unknown");
                }
                
                const key = JSON.stringify([row.employee_code, String(row.unit || "").trim().toLowerCase(), row.issue_year, row.issue_month, periodLabel]);
                
                if (!grouped.has(key)) {
                    grouped.set(key, {
                        employee_code: row.employee_code,
                        employee_name: row.employee_name,
                        father_name: row.father_name || "",
                        unit: row.unit,
                        payroll_month: periodLabel,
                        total_amount: 0,
                        items: {}
                    });
                }
                
                const empData = grouped.get(key);
                const qty = Number(row.quantity || 0);
                const amount = Number(row.amount || 0);
                
                // Aggregate items and True Exact Total Amount
                empData.items[row.item_name] = (empData.items[row.item_name] || 0) + qty;
                empData.total_amount += amount;
            });
            
            const itemsList = Array.from(uniqueItems).sort();
            const rows = Array.from(grouped.values()).map((row, index) => ({ sr_no: index + 1, ...row, total_amount: Number(row.total_amount.toFixed(2)) }));
            // One metadata column for each report item. The current entitlement and
            // actual price are settings; the effective deduction rate is historical
            // for items with approvals. Never suggest a single rate when it varies.
            const normalize = value => String(value || '').trim().toLowerCase();
            const display = (values) => {
                const unique = [...new Set(values.map(value => value == null ? 'N/A' : value))];
                return unique.length > 1 ? 'Varies' : (unique[0] ?? 'N/A');
            };
            const contexts = [...new Map(deductions.map(row => {
                const year = row.issue_year && row.issue_month ? Number(row.issue_year) - (Number(row.issue_month) < 4 ? 1 : 0) : null;
                return [JSON.stringify([normalize(row.unit), year]), { unit: normalize(row.unit), year }];
            })).values()];
            const policyMap = new Map(all('SELECT unit, item_name, item_cost, yearly_entitlement FROM unit_policies ORDER BY id')
                .map(row => [JSON.stringify([normalize(row.unit), normalize(row.item_name)]), row]));
            const annualMap = new Map(all("SELECT item_name, financial_year, allowed_quantity FROM annual_policies WHERE lower(trim(COALESCE(status, 'Active'))) IN ('active', 'unconfigured') ORDER BY id")
                .map(row => [JSON.stringify([normalize(row.item_name), Number(row.financial_year)]), Number(row.allowed_quantity)]));
            const actualMap = new Map(all('SELECT item_name, actual_price FROM actual_item_prices ORDER BY updated_at, item_name')
                .map(row => [normalize(row.item_name), Number(row.actual_price)]));
            const mode = scalar("SELECT setting_value FROM app_settings WHERE setting_key = 'review_queue_calculation_mode'");
            const itemInfo = itemsList.map(item => {
                const key = normalize(item);
                const approved = deductions.filter(row => normalize(row.item_name) === key);
                const unitPolicies = contexts.map(context => policyMap.get(JSON.stringify([context.unit, key])));
                const limits = contexts.map((context, index) => {
                    const annual = annualMap.get(JSON.stringify([key, context.year]));
                    const unit = unitPolicies[index]?.yearly_entitlement;
                    return mode === 'unit_wise' ? unit : mode === 'combined' ? `Annual: ${annual ?? 'N/A'} / Unit: ${unit ?? 'N/A'}` : annual;
                });
                return { item, max_supplied_pa: display(limits),
                    deduction_rate: display(approved.length ? approved.map(row => Number(Number(row.rate).toFixed(2))) : unitPolicies.map(policy => policy?.item_cost)),
                    actual_rate: actualMap.get(key) ?? 'N/A' };
            });
            return { items: itemsList, itemInfo, rows };
        },

        getMonthlyAnalytics(filters) {
            const { where, params, joinReviewQueue } = buildBaseFilter(filters);
            const decisionRegister = getDecisionRegister(filters);
            const summary = getSummaryCards(where, params, joinReviewQueue, decisionRegister);
            const itemWise = all(`SELECT ui.item_name AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY lower(ui.item_name) ORDER BY value DESC`, params);
            const unitWise = all(`SELECT COALESCE(ui.unit, 'Unknown') AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY lower(ui.unit) ORDER BY value DESC LIMIT 10`, params);
            const topEmployees = all(`SELECT ui.employee_name AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY ui.employee_code ORDER BY value DESC LIMIT 10`, params);
            const table = getDetailedTable(where, params, joinReviewQueue);
            return { summary, itemWise, unitWise, topEmployees, table, decisionRegister };
        },

        getYearlyAnalytics(filters) {
            const { where, params, joinReviewQueue } = buildBaseFilter(filters);
            const decisionRegister = getDecisionRegister(filters);
            const summary = getSummaryCards(where, params, joinReviewQueue, decisionRegister);
            const monthlyTrend = all(`SELECT COALESCE(ui.issue_month, 0) AS month_num, SUM(ui.quantity) AS total_qty, SUM(ui.quantity * ${issueRate}) AS total_cost, 0 AS total_recovery FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY ui.issue_month ORDER BY ui.issue_month ASC`, params);
            // Preserve the canonical payroll period even for allocations covering several issue months.
            for (const record of decisionRegister.filter(row => row.decision === 'Deduct')) {
                const month = Number(record.issue_month || 0);
                let bucket = monthlyTrend.find(row => Number(row.month_num) === month);
                if (!bucket) { bucket = { month_num: month, total_qty: 0, total_cost: 0, total_recovery: 0 }; monthlyTrend.push(bucket); }
                bucket.total_recovery = Number((bucket.total_recovery + record.deduction_amount).toFixed(2));
            }
            monthlyTrend.sort((a, b) => a.month_num - b.month_num);
            const itemWise = all(`SELECT ui.item_name AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY lower(ui.item_name) ORDER BY value DESC LIMIT 15`, params);
            const unitWise = all(`SELECT COALESCE(ui.unit, 'Unknown') AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY lower(ui.unit) ORDER BY value DESC LIMIT 15`, params);
            const topEmployees = all(`SELECT ui.employee_name AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY ui.employee_code ORDER BY value DESC LIMIT 15`, params);
            const table = getDetailedTable(where, params, joinReviewQueue);
            return { summary, monthlyTrend, itemWise, unitWise, topEmployees, table, decisionRegister };
        },

        getUnitWiseAnalytics(filters) {
            const { where, params, joinReviewQueue } = buildBaseFilter(filters);
            const decisionRegister = getDecisionRegister(filters);
            const summary = getSummaryCards(where, params, joinReviewQueue, decisionRegister);
            const itemWise = all(`SELECT ui.item_name AS label, SUM(ui.quantity) AS value, SUM(ui.quantity * ${issueRate}) AS cost FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY lower(ui.item_name) ORDER BY value DESC`, params);
            const topEmployees = all(`SELECT ui.employee_name AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY ui.employee_code ORDER BY value DESC LIMIT 20`, params);
            const table = getDetailedTable(where, params, joinReviewQueue);
            return { summary, itemWise, topEmployees, table, decisionRegister };
        },

        getItemWiseAnalytics(filters) {
            const { where, params, joinReviewQueue } = buildBaseFilter(filters);
            const decisionRegister = getDecisionRegister(filters);
            const summary = getSummaryCards(where, params, joinReviewQueue, decisionRegister);
            const unitWise = all(`SELECT COALESCE(ui.unit, 'Unknown') AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY lower(ui.unit) ORDER BY value DESC LIMIT 20`, params);
            const monthlyTrend = all(`SELECT COALESCE(ui.issue_month, 0) AS month_num, SUM(ui.quantity) AS total_qty FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY ui.issue_month ORDER BY ui.issue_month ASC`, params);
            const topEmployees = all(`SELECT ui.employee_name AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY ui.employee_code ORDER BY value DESC LIMIT 20`, params);
            const table = getDetailedTable(where, params, joinReviewQueue);
            return { summary, unitWise, monthlyTrend, topEmployees, table, decisionRegister };
        },

        getEmployeeWiseAnalytics(filters) {
            const { where, params, joinReviewQueue } = buildBaseFilter(filters);
            const decisionRegister = getDecisionRegister(filters);
            const summary = getSummaryCards(where, params, joinReviewQueue, decisionRegister);
            const itemWise = all(`SELECT ui.item_name AS label, SUM(ui.quantity) AS value FROM uniform_issues ui ${joinReviewQueue} ${where} GROUP BY lower(ui.item_name) ORDER BY value DESC`, params);
            const timeline = all(`SELECT ui.issued_at, ui.item_name, ui.quantity, COALESCE(rqi.decision, 'OK') AS decision_status FROM uniform_issues ui ${joinReviewQueue} ${where} ORDER BY ui.issued_at DESC`, params);
            const table = getDetailedTable(where, params, joinReviewQueue);
            return { summary, itemWise, timeline, table, decisionRegister };
        }
    };
};
