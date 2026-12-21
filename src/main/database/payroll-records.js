const { policyRateSql } = require('./deduction-rates');

// Shared allocation snapshot: one row per review and decision. The latest
// active approved deduction is authoritative (including a legitimate zero).
function getPayrollRecords(all, filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.fy) { clauses.push('CAST(rq.issue_year AS INTEGER) = ?'); params.push(Number(filters.fy)); }
    if (filters.month) { clauses.push('CAST(rq.issue_month AS INTEGER) = ?'); params.push(Number(filters.month)); }
    if (filters.unit) { clauses.push("lower(COALESCE(rq.unit, e.unit, '')) = lower(?)"); params.push(filters.unit); }
    if (filters.employee) { clauses.push('rqi.employee_code = ?'); params.push(filters.employee); }
    if (filters.item) { clauses.push('lower(rqi.item_name) = lower(?)'); params.push(filters.item); }
    const where = clauses.length ? 'AND ' + clauses.join(' AND ') : '';
    return all(`
        WITH allocation_rows AS (
          SELECT id, review_queue_id, employee_code, item_name, remarks, reviewed_by, reviewed_at, is_corrected, is_active,
                 deducted_quantity AS quantity, 'Deduct' AS decision FROM review_queue_items WHERE deducted_quantity > 0 AND COALESCE(is_active, 1) = 1
          UNION ALL SELECT id, review_queue_id, employee_code, item_name, remarks, reviewed_by, reviewed_at, is_corrected, is_active,
                 waived_quantity, 'Waive' FROM review_queue_items WHERE waived_quantity > 0 AND COALESCE(is_active, 1) = 1
          UNION ALL SELECT id, review_queue_id, employee_code, item_name, remarks, reviewed_by, reviewed_at, is_corrected, is_active,
                 held_quantity, 'Hold' FROM review_queue_items WHERE held_quantity > 0 AND COALESCE(is_active, 1) = 1
        )
        SELECT
          MIN(rqi.id) AS id,
          rq.id AS review_id,
          MAX(rq.status) AS current_status,
          rqi.decision AS record_type,
          rqi.employee_code,
          COALESCE(MAX(e.employee_name), MAX(rq.employee_name), rqi.employee_code) AS employee_name,
          MAX(e.father_name) AS father_name,
          COALESCE(MAX(rq.unit), MAX(e.unit), '') AS unit,
          rqi.item_name,
          SUM(rqi.quantity) AS quantity,
          CASE WHEN rqi.decision = 'Deduct' AND MAX(sd.amount) IS NOT NULL AND SUM(rqi.quantity) > 0
            THEN MAX(sd.amount) / SUM(rqi.quantity)
            ELSE COALESCE(MAX(${policyRateSql("COALESCE(rq.unit, e.unit, '')", 'rqi.item_name')}), MAX(rq.item_cost), 0) END AS rate,
          CASE WHEN rqi.decision = 'Deduct'
            THEN COALESCE(MAX(sd.amount), SUM(rqi.quantity * COALESCE(${policyRateSql("COALESCE(rq.unit, e.unit, '')", 'rqi.item_name')}, rq.item_cost, 0)))
            ELSE 0 END AS amount,
          COALESCE(MAX(rqi.remarks), MAX(rq.remarks), '') AS remarks,
          MAX(rq.issue_month) AS issue_month,
          MAX(rq.issue_year) AS issue_year,
          MAX(rq.issue_period_label) AS issue_period_label,
          MAX(rqi.reviewed_by) AS reviewed_by,
          MAX(rqi.reviewed_at) AS reviewed_at,
          rqi.decision,
          MAX(rqi.is_corrected) AS is_corrected
        FROM allocation_rows rqi
        JOIN review_queue rq ON rq.id = rqi.review_queue_id
        LEFT JOIN (SELECT employee_code, MAX(employee_name) AS employee_name, MAX(father_name) AS father_name, MAX(unit) AS unit FROM employees GROUP BY employee_code) e ON e.employee_code = rqi.employee_code

        LEFT JOIN (
          SELECT d.review_id, d.amount
          FROM salary_deductions d
          JOIN (SELECT review_id, MAX(id) AS id FROM salary_deductions WHERE COALESCE(is_active, 1) = 1 GROUP BY review_id) latest
            ON latest.id = d.id
        ) sd ON sd.review_id = rq.id
        WHERE rqi.decision IN ('Deduct', 'Waive', 'Hold') AND COALESCE(rqi.is_active, 1) = 1
        ${where}
        GROUP BY rq.id, rqi.decision, rqi.item_name, rqi.employee_code
        ORDER BY MAX(COALESCE(rqi.reviewed_at, rq.decided_at, rq.created_at)) DESC, MIN(rqi.id) DESC
      `, params);
}

// Saved amounts are review-level snapshots, not child-level price histories.
// Allocate across the affected issues by quantity, rounding cumulative shares so
// all children add up exactly to the saved amount even across distribution months.
function deductedIssueAllocationsSql() {
    return `WITH issue_quantities AS (
        SELECT review_queue_id AS review_id, uniform_issue_id, SUM(deducted_quantity) AS quantity
        FROM review_queue_items WHERE COALESCE(is_active, 1) = 1 AND deducted_quantity > 0
        GROUP BY review_queue_id, uniform_issue_id
    ), cumulative AS (
        SELECT *, SUM(quantity) OVER (PARTITION BY review_id) AS total_quantity,
            SUM(quantity) OVER (PARTITION BY review_id ORDER BY uniform_issue_id ROWS UNBOUNDED PRECEDING) AS cumulative_quantity
        FROM issue_quantities
    ), valued AS (
        SELECT c.*, COALESCE(sd.amount, c.total_quantity * COALESCE(
            ${policyRateSql("COALESCE(rq.unit, e.unit, '')", "rq.item_name")}, rq.item_cost, 0)) AS total_amount
        FROM cumulative c JOIN review_queue rq ON rq.id = c.review_id
        LEFT JOIN (SELECT employee_code, MAX(unit) AS unit FROM employees GROUP BY employee_code) e ON e.employee_code = rq.employee_code
        LEFT JOIN salary_deductions sd ON sd.id = (
            SELECT MAX(id) FROM salary_deductions WHERE review_id = c.review_id AND COALESCE(is_active, 1) = 1
        )
    )
    SELECT review_id, uniform_issue_id, quantity, total_amount / total_quantity AS effective_rate,
        ROUND(total_amount * cumulative_quantity / total_quantity, 2)
        - ROUND(total_amount * (cumulative_quantity - quantity) / total_quantity, 2) AS amount
    FROM valued`;
}

module.exports = { getPayrollRecords, deductedIssueAllocationsSql };
