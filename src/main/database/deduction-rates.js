// Actual price is a separate inventory valuation, never a salary deduction rate.
function actualRateSql(itemExpression) {
    return `(SELECT ap.actual_price FROM actual_item_prices ap
        WHERE lower(trim(ap.item_name)) = lower(trim(${itemExpression}))
          AND ap.actual_price > 0
        ORDER BY ap.updated_at DESC, ap.item_name LIMIT 1)`;
}

function policyRateSql(unitExpression, itemExpression) {
    return `(SELECT up.item_cost FROM unit_policies up
        WHERE lower(trim(up.unit)) = lower(trim(${unitExpression}))
          AND lower(trim(up.item_name)) = lower(trim(${itemExpression}))
        ORDER BY up.id DESC LIMIT 1)`;
}

function resolveDeductionRate(scalar, review, itemName = review?.item_name) {
    const rate = scalar(`SELECT ${policyRateSql('?', '?')}`,
        [review?.unit || '', itemName || '']);
    return rate == null ? null : Number(rate);
}

function requireDeductionRate(scalar, review, itemName = review?.item_name) {
    if (!String(review?.unit || '').trim() || (review?.id && scalar(`SELECT COUNT(*) FROM review_queue_items q JOIN uniform_issues u ON u.id=q.uniform_issue_id WHERE q.review_queue_id=? AND COALESCE(q.is_active,1)=1 AND trim(COALESCE(u.unit,''))=''`, [review.id]))) {
        throw new Error('Assign the correct missing unit in Employee Records before approving a salary deduction.');
    }
    if (review?.employee_code && Number(scalar("SELECT COUNT(*) FROM employees WHERE upper(trim(employee_code))=upper(trim(?))",[review.employee_code])) > 1) throw new Error("Resolve the ambiguous saved employee code before approving a salary deduction.");
    // A same-code identity conflict is unsafe for new deductions until the reviewer resolves it.
    if (review?.employee_code && scalar(`SELECT COUNT(*) FROM employee_identity_reviews r WHERE r.status='Pending'
        AND json_extract(r.incoming_payload,'$.incoming_employee.code_conflict')=1
        AND (upper(trim(r.incoming_code))=upper(trim(?)) OR EXISTS (
            SELECT 1 FROM json_each(r.candidate_employee_ids) j JOIN employees e ON e.id=j.value
            WHERE upper(trim(e.employee_code))=upper(trim(?))))`, [review.employee_code,review.employee_code])) {
        throw new Error('Resolve the pending employee code conflict in Duplicate Employees before approving a salary deduction.');
    }
    const rate = resolveDeductionRate(scalar, review, itemName);
    if (!Number.isFinite(rate) || rate <= 0) {
        throw new Error(`Set a positive Deduction Rate in Rules & Prices for ${itemName || 'this item'} / ${review?.unit || 'Unknown Unit'} before deducting. Use Waive for no charge.`);
    }
    return rate;
}

// A later approval in a partially completed review must not reprice units
// already approved. Explicit Correction Centre actions retain their existing
// behavior of recalculating the corrected review at the current rate.
function amountForAdditionalDeduction(scalar, review, previousQuantity, finalQuantity) {
    const previousAmount = scalar(`SELECT (SELECT amount FROM salary_deductions
        WHERE review_id = ? AND COALESCE(is_active, 1) = 1 ORDER BY id DESC LIMIT 1)`, [review.id]);
    const extra = previousAmount == null ? finalQuantity : Math.max(0, finalQuantity - previousQuantity);
    if (!extra) return Number(previousAmount ?? 0);
    const rate = requireDeductionRate(scalar, review);
    const amount = Number(previousAmount ?? 0) + extra * rate;
    return Math.round((amount + Number.EPSILON) * 100) / 100;
}

module.exports = { actualRateSql, policyRateSql, resolveDeductionRate, requireDeductionRate, amountForAdditionalDeduction };
