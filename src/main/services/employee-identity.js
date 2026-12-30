// Identity normalization is shared across import, review and master-data edits.
// Codes remain as displayed; comparison ignores case and whitespace differences.
function codeKey(value) {
    return String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
}
function identityField(value) {
    return String(value ?? '').trim().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
function identityConflicts(a, b) {
    return [['employee name', 'employee_name'], ['father name', 'father_name'], ['mobile number', 'mobile_number']]
        .filter(([, field]) => identityField(a?.[field]) && identityField(b?.[field]) && identityField(a[field]) !== identityField(b[field]))
        .map(([label]) => label);
}
function possibleSamePerson(a, b) {
    const name = identityField(a?.employee_name);
    return Boolean(name && name === identityField(b?.employee_name) &&
        ['father_name', 'mobile_number'].some(field => identityField(a?.[field]) && identityField(a[field]) === identityField(b?.[field])));
}
function validCode(value) {
    return Boolean(codeKey(value) && !['NEW', 'LEFT', 'LIFT', 'BLANK'].includes(codeKey(value)));
}
module.exports = { codeKey, identityField, identityConflicts, possibleSamePerson, validCode };
