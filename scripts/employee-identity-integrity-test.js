const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const { importWorkbook, buildValidatedImport } = require('../src/main/import/smart-importer');
const header = ['Employee Code','Employee Name','Father Name','Unit','Godown','Mobile','Month','Shirt','Belt Black'];
const row = (code,name,father,unit,shirt=1,belt=0,mobile='') => [code,name,father,unit,'Store',mobile,'Apr 2026',shirt,belt];
function workbook(dir,name,rows) {
    const file = path.join(dir,name+'.xlsx'), wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([header,...rows]),'Distribution');
    XLSX.writeFile(wb,file); return file;
}
async function main() {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'uniform-identity-integrity-'));
    const SQL=await require('sql.js')();
    const query=(db,sql,params=[])=>{ const raw=new SQL.Database(fs.readFileSync(db.dbPath)); try {
        const stmt=raw.prepare(sql); stmt.bind(params); const rows=[]; while(stmt.step())rows.push(stmt.getAsObject()); stmt.free(); return rows;
    } finally { raw.close(); }};
    const fresh=async name=>{const dir=path.join(root,name);fs.mkdirSync(dir);return {dir,db:await createDatabase(dir)}};
    const issues=db=>query(db,'SELECT * FROM uniform_issues ORDER BY id');
    const pending=db=>db.getEmployeeIdentityReviews().filter(r=>r.status==='Pending');
    const decide=(db,r,deduct,waive=0,hold=0)=>db.updateReview({id:r.id,status:'Completed',approved_by:'Test',reason:'Synthetic fixture',quantity_decisions:{deduct,waive,hold}});
    const rate=(db,unit,item='Shirt')=>db.upsertPolicy({unit,item_name:item,yearly_entitlement:0,item_cost:25});
    const recalc=(db,code)=>db.recalculateReviewsForEmployee(code);
    try {
        // Same-workbook collision and benign repeated code, including whitespace/case.
        const a=await fresh('same-code');
        const first=workbook(a.dir,'collision',[row('A001','Person One','Parent One','Unit A'),row(' a001 ','Person One','Parent One','Unit B',0,1),row('A001','Person Two','Parent Two','Unit B',2)]);
        const summary=importWorkbook(first,a.db);
        assert.equal(summary.employeeIdentityReviewCount,1);
        assert.equal(a.db.getState().employees.length,1);
        assert.deepEqual(issues(a.db).map(i=>i.employee_name),['Person One','Person One']);
        let review=pending(a.db)[0]; assert.equal(review.candidates[0].employee_code,'A001'); assert.equal(review.incoming.incoming_issues.length,1);
        rate(a.db,'Unit A');recalc(a.db,'A001');
        assert.throws(()=>decide(a.db,a.db.getReviewQueueStage2('A001').find(r=>r.item_name==='Shirt'),1),/identity|code conflict/i);
        assert.throws(()=>a.db.resolveEmployeeIdentityReview({reviewId:review.id,resolution:'Different Employees',newEmployeeCode:'a001'}),/different code|already assigned/i);
        a.db.resolveEmployeeIdentityReview({reviewId:review.id,resolution:'Different Employees',newEmployeeCode:'A002'});
        recalc(a.db,'A002'); assert.equal(a.db.getState().employees.length,2);
        assert.equal(issues(a.db).filter(i=>i.employee_code==='A002').reduce((n,i)=>n+i.quantity,0),2);
        importWorkbook(first,a.db);
        assert.equal(issues(a.db).length,3,'reimport must not repeat resolved distributions');
        console.log('PASS: same-workbook duplicate code, distinct resolution, deduction guard, repeat import');
        // Identical personal details with different codes and different items. Preserve even equal-looking separate source rows.
        const b=await fresh('same-person');
        const second=workbook(b.dir,'duplicates',[row('B001','Same Person','Same Parent','Unit A',1),row('B002','Same Person','Same Parent','Unit B',0,1),row('B002','Same Person','Same Parent','Unit B',0,1)]);
        importWorkbook(second,b.db); review=pending(b.db)[0];
        assert.equal(review.candidates[0].employee_code,'B001');
        assert.equal(review.incoming.incoming_issues.length,2);
        // repeated staging of the same workbook must not duplicate distributions on resolution
        importWorkbook(second,b.db); review=pending(b.db)[0];
        assert.equal(review.incoming.incoming_issues.length,2,"repeat staged input must not double the displayed records");
        b.db.resolveEmployeeIdentityReview({reviewId:review.id,resolution:'Same Employee',employeeId:review.candidates[0].id});
        recalc(b.db,'B001');
        assert.equal(b.db.getState().employees.length,1);
        assert.equal(issues(b.db).length,3);
        assert.ok(b.db.getEmployeeCodeAliases().some(x=>x.alias_code==='B002'&&x.employee_code==='B001'));
        importWorkbook(second,b.db); assert.equal(issues(b.db).length,3);
        console.log('PASS: same-workbook cross-code identity, alias, distinct source rows and repeat import');
        // Existing duplicates from older versions (explicit fixture setup) with finalized review and hold.
        const c=await fresh('legacy-pair');
        c.db.bulkUpsertEmployees([{employee_code:'C001',employee_name:'Legacy Person',father_name:'Legacy Parent',unit:'Unit A'},{employee_code:'C002',employee_name:'Legacy Person',father_name:'Legacy Parent',unit:'Unit B'}]);
        const f=workbook(c.dir,'legacy',[row('C001','Legacy Person','Legacy Parent','Unit A',3),row('C002','Legacy Person','Legacy Parent','Unit B',0,1)]);
        importWorkbook(f,c.db);
        rate(c.db,'Unit A');rate(c.db,'Unit B','Belt Black'); recalc(c.db,'C001');recalc(c.db,'C002');
        decide(c.db,c.db.getReviewQueueStage2('C001')[0],1,1,1);
        decide(c.db,c.db.getReviewQueueStage2('C002')[0],1);
        const archive=c.db.archiveCurrentPayrollRegister({archive_name:'Fixture'});
        const before=issues(c.db); const approvedBefore=query(c.db,'SELECT id,amount FROM salary_deductions ORDER BY id');
        review=pending(c.db).find(r=>r.isExistingPair);
        assert.ok(review); assert.equal(review.candidates[0].distribution_history.length,1); assert.equal(review.incoming.incoming_issues.length,1);
        const keep=review.incoming.incoming_employee.id;
        c.db.resolveEmployeeIdentityReview({reviewId:review.id,resolution:'Same Employee',employeeId:keep}); recalc(c.db,'C002');
        assert.equal(c.db.getState().employees.length,1);
        assert.deepEqual(issues(c.db).map(i=>[i.id,i.quantity,i.unit]),before.map(i=>[i.id,i.quantity,i.unit]));
        assert.ok(issues(c.db).every(i=>i.employee_code==='C002'));
        assert.deepEqual(query(c.db,'SELECT id,amount FROM salary_deductions ORDER BY id'),approvedBefore);
        assert.ok(query(c.db,'SELECT employee_code FROM review_hold_events').every(r=>r.employee_code==='C002'));
        assert.ok(c.db.getPayrollArchiveData(archive).records.every(r=>r.employee_code==='C002'));
        assert.equal(pending(c.db).filter(r=>r.isExistingPair).length,0);
        // Rename the retained code, preserve aliases and resolved history, then reimport both old codes.
        c.db.updateEmployee({original_employee_code:'C002',employee_code:'C003'});
        recalc(c.db,'C003');
        for(const t of ['uniform_issues','review_queue','review_queue_items','review_hold_events','payroll_batch_records','salary_deductions','waive_records','review_decisions','recovery_records']) {
            assert.equal(query(c.db,`SELECT * FROM ${t} WHERE employee_code IN ('C001','C002')`).length,0,t);
        }
        assert.deepEqual(query(c.db,'SELECT id,amount FROM salary_deductions ORDER BY id'),approvedBefore);
        assert.ok(c.db.getEmployeeCodeAliases().filter(a=>['C001','C002'].includes(a.alias_code)).every(a=>a.employee_code==='C003'));
        importWorkbook(f,c.db); assert.equal(issues(c.db).length,before.length);
        const wrong=workbook(c.dir,'wrong-alias',[row('C001','Different Person','Different Parent','Unit A')]);
        importWorkbook(wrong,c.db); assert.equal(issues(c.db).length,before.length);
        assert.ok(pending(c.db).some(r=>r.incoming.incoming_employee.employee_code==='C001'));
        c.db=await createDatabase(c.dir); assert.equal(c.db.getState().employees[0].employee_code,'C003');
        console.log('PASS: legacy pair consolidation, hold/archive/approved amounts, code propagation, old aliases and persistence');
        // Dismissing a saved pair is persistent and never merges.
        const d=await fresh('separate');
        d.db.bulkUpsertEmployees([{employee_code:'D001',employee_name:'Same',father_name:'Parent'},{employee_code:'D002',employee_name:'Same',father_name:'Parent'}]);
        review=pending(d.db).find(r=>r.isExistingPair);
        d.db.resolveEmployeeIdentityReview({reviewId:review.id,resolution:'Different Employees'});
        d.db=await createDatabase(d.dir); assert.equal(d.db.getState().employees.length,2); assert.equal(pending(d.db).length,0);
        console.log('PASS: existing pair kept separate after restart');
        const separateImport=await fresh('separate-import');
        const sf=workbook(separateImport.dir,'same-details',[row('S001','Same Person','Same Parent','Unit A'),row('S002','Same Person','Same Parent','Unit B',0,1)]);
        importWorkbook(sf,separateImport.db);
        const staged=pending(separateImport.db)[0];
        separateImport.db.resolveEmployeeIdentityReview({reviewId:staged.id,resolution:'Different Employees'});
        assert.equal(separateImport.db.getState().employees.length,2);
        assert.equal(pending(separateImport.db).length,0,'explicitly separate import cases should not immediately reappear as saved-pair conflicts');
        importWorkbook(sf,separateImport.db); assert.equal(issues(separateImport.db).length,2);
        console.log('PASS: explicitly separate imported identities remain separate');
        // Missing unit: both employee-only and distribution rows, existing good units preserved, no deduction until filled.
        const e=await fresh('missing-unit');
        const missing=workbook(e.dir,'missing',[row('E001','Missing Unit','Parent One','',2),row('E001','Missing Unit','Parent One','Known Unit',0,1),row('E002','No Items','Parent Two','',0,0)]);
        const ms=importWorkbook(missing,e.db); assert.equal(ms.missingUnitRows,2);assert.equal(ms.failedCount,0);
        assert.equal(e.db.getState().employees.find(x=>x.employee_code==='E001').missing_unit_issue_count,1);
        assert.equal(e.db.getState().employees.find(x=>x.employee_code==='E002').unit,'');
        const missingReview=e.db.getReviewQueueStage2('E001').find(x=>x.item_name==='Shirt');
        assert.throws(()=>decide(e.db,missingReview,2),/missing unit/i);
        rate(e.db,'Correct Unit');e.db.updateEmployee({original_employee_code:'E001',employee_code:'E001',unit:'Correct Unit',fill_missing_unit:true});recalc(e.db,'E001');
        assert.deepEqual(issues(e.db).map(x=>x.unit),['Correct Unit','Known Unit']);
        assert.equal(e.db.getState().employees.find(x=>x.employee_code==='E001').missing_unit_issue_count,0);
        decide(e.db,e.db.getReviewQueueStage2('E001').find(x=>x.item_name==='Shirt'),2);
        assert.equal(query(e.db,"SELECT amount FROM salary_deductions WHERE employee_code='E001'")[0].amount,50);
        assert.throws(()=>e.db.updateEmployee({original_employee_code:'E001',employee_code:'e002'}),/another employee/);
        assert.throws(()=>e.db.updateEmployee({original_employee_code:'E001',employee_code:'BLANK'}),/valid/);
        console.log('PASS: missing units, explicit targeted repair, safe deduction, invalid/code collision');
        // A legacy double-owner code cannot be guessed or modified; detect explicitly, block unsafe reimport.
        const legacy=await fresh('legacy-ambiguous-code');
        legacy.db.bulkUpsertEmployees([{employee_code:'L001',employee_name:'Owner One',father_name:'Parent One'}]);
        const raw=new SQL.Database(fs.readFileSync(legacy.db.dbPath));
        raw.run("INSERT INTO employees (employee_code,employee_name,father_name,status) VALUES ('l001','Owner Two','Parent Two','Active')");
        fs.writeFileSync(legacy.db.dbPath,Buffer.from(raw.export()));raw.close();legacy.db=await createDatabase(legacy.dir);
        assert.ok(pending(legacy.db).some(r=>r.isAmbiguousCode));
        assert.throws(()=>legacy.db.updateEmployee({original_employee_code:'L001',employee_code:'L002'}),/ambiguous/);
        assert.throws(()=>importWorkbook(workbook(legacy.dir,'ambiguous',[row('L001','Owner One','Parent One','Unit A')]),legacy.db),/multiple saved owners/);
        assert.equal(legacy.db.getState().employees.length,2);
        console.log('PASS: legacy ambiguous code flagged; unsafe rename and import blocked');
        // Code generation cannot take a real code from a later row.
        const generated=buildValidatedImport({worksheetRows:[{employee_code:'NEW',employee_name:'New Person',father_name:'New Parent',items:[]},{employee_code:'EMP000001',employee_name:'Actual Person',father_name:'Other Parent',items:[]}],summary:{selectedSheet:'Test'}});
        assert.equal(new Set(generated.validEmployees.map(x=>x.employee_code)).size,2);
        console.log('PASS: generated code reservation');
    } finally { fs.rmSync(root,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
