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
