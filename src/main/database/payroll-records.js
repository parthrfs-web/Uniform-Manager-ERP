const { policyRateSql } = require('./deduction-rates');

// Shared allocation snapshot: one row per review and decision. The latest
// active approved deduction is authoritative (including a legitimate zero).
function getPayrollRecords(all, filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.fy) { clauses.push('CAST(rq.issue_year AS INTEGER) = ?'); params.push(Number(filters.fy)); }
    if (filters.month) { clauses.push('CAST(rq.issue_month AS INTEGER) = ?'); params.push(Number(filters.month)); }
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
          rqi.decision AS record_type,
          rqi.employee_code,
          COALESCE(MAX(e.employee_name), MAX(rq.employee_name), rqi.employee_code) AS employee_name,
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
        LEFT JOIN (SELECT employee_code, MAX(employee_name) AS employee_name, MAX(unit) AS unit FROM employees GROUP BY employee_code) e ON e.employee_code = rqi.employee_code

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

module.exports = { getPayrollRecords };
