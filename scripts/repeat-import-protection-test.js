const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const XLSX = require('xlsx');
const { createDatabase } = require('../src/main/database/database');
const importer = require('../src/main/import/smart-importer');
const header = ['Employee Code','Employee Name','Father Name','Unit','Godown','Mobile','Month','Shirt','Belt Black'];
const row = (code,name,father,unit,shirt=1,belt=0) => [code,name,father,unit,'Store','','Apr 2026',shirt,belt];
function workbook(dir,name,rows) {
  const file = path.join(dir,name+'.xlsx'), wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([header,...rows]),'Distribution');
  XLSX.writeFile(wb,file);
  return file;
}
function preview(db,file) {
  const parsed = importer.parseCandidate(file);
  const state = db.getState();
  const validated = importer.buildValidatedImport(parsed,state.employees,state.employeeCodeAliases || [],db.getEmployeeIdentityEvidence(parsed.employees.map(e=>e.employee_code)));
  return {...validated,summary:{...parsed.summary,...validated.stats,duplicate:db.hasImportHash(parsed.summary.importHash)},
    reconciliation:db.previewUniformIssueReconciliation(validated.validIssues,file)};
}
// Exercise the actual Electron commit handler with a real temporary database,
// using the real preview session and mocking the Electron runtime/unrelated services.
async function commitViaDesktop(db, data, request) {
  const handlers = new Map();
  const filename = path.resolve(__dirname,'../src/main/main.js');
  const nativeRequire = createRequire(filename);
  const context = vm.createContext({
    require(name) {
      if (name === 'electron') return {app:{whenReady:()=>({then(){}}),on(){}},ipcMain:{handle:(key,fn)=>handlers.set(key,fn)}};
      if (name === './import/worker-runner' || name === './services/review-queue-updates' || name === './services/export-engine') return {};
      return nativeRequire(name);
    },
    __dirname:path.dirname(filename), console, setTimeout, fixtureDb:db, fixtureData:data
  });
  vm.runInContext(fs.readFileSync(filename,'utf8'),context);
  const published = vm.runInContext('db = fixtureDb; importPreviewSession.publish(importPreviewSession.begin(), fixtureData)',context);
  const commitRequest = {...request,previewId:published.previewId,summary:published.summary};
  const result = await handlers.get('app:commitImport')({sender:{send(){}}},commitRequest);
  assert.equal(result.ok,true,result.error);
  assert.equal(vm.runInContext('importPreviewSession.current',context),null);
  const replay = await handlers.get('app:commitImport')({sender:{send(){}}},commitRequest);
  assert.equal(replay.ok,false);
  assert.match(replay.error,/stale/);
  return result.data.summary;
}
async function verifyRenderer(data) {
  const nodes = new Map(), handlers = new Map();
  const select = {value:'',dataset:{importReconciliation:String(data.reconciliation.reconciliationCases[0].incomingIndex)},closest(){return this;}};
  function get(id) {
    if (!nodes.has(id)) nodes.set(id,{style:{},textContent:'',innerHTML:'',classList:{add(){},remove(){},toggle(){}},setAttribute(){},addEventListener(type,fn){handlers.set(id+':'+type,fn);}});
    return nodes.get(id);
  }
  let error;
  const ctx = vm.createContext({
    document:{getElementById:get,querySelectorAll:()=>[select]},
    window:{uniformManager:{previewImportSelectedSheet:async()=>({preview:data})}},
    pendingInspection:{filePath:'fixture.xlsx'},selectedSheetName:'Distribution',currentPreviewData:null,
    toast(){},startProgress(){},stopProgress(){},failProgress(){},showImportError(e){error=e;},escapeHtml:String,setTimeout
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/renderer/import/import.js'),'utf8'),ctx);
  await handlers.get('confirmImportBtn:click')();
  assert.equal(error,undefined);
  const change = handlers.get('previewReconciliation:change');
  assert.equal(get('commitImportBtn').disabled,false);
  assert.match(get('commitImportBtn').textContent,/Skip Workbook/);
  assert.equal(get('previewReconciliationDetails').style.display,'none');
  assert.equal(get('previewValidationPanel').style.display,'none');
  assert.equal(get('previewIdentityReview').style.display,'none');
  assert.match(get('previewReconciliation').innerHTML,/preserving saved employee details/);
  change({target:{id:'forceDuplicateImportAsNew',checked:true}});
  assert.equal(get('commitImportBtn').disabled,true);
  assert.equal(get('previewReconciliationDetails').style.display,'');
  assert.equal(get('previewValidationPanel').style.display,'');
  select.value='insert';change({target:select});
  assert.equal(get('commitImportBtn').disabled,false);
  change({target:{id:'forceDuplicateImportAsNew',checked:false}});
  assert.equal(get('commitImportBtn').disabled,false);
  assert.equal(select.value,'');
  assert.equal(Object.keys(ctx.currentPreviewData.reconciliationActions).length,0);
  change({target:{id:'forceDuplicateImportAsNew',checked:true}});
  assert.equal(get('commitImportBtn').disabled,true);
  // A genuinely changed workbook still requires explicit reconciliation.
  ctx.currentPreviewData.summary.duplicate=false;
  ctx.currentPreviewData.forceDuplicateAsNew=false;
  ctx.refreshImportReconciliationControls();
  assert.equal(get('commitImportBtn').disabled,true);
  assert.equal(get('previewReconciliationDetails').style.display,'');
  console.log('PASS: duplicate preview skips by default; explicit new batch and changed workbook retain reconciliation safeguards');
}
async function main() {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'uniform-repeat-protection-'));
  try {
    const file=workbook(root,'Identity_Test',[
      row('A001','Person One','Parent One','RAYZON'),
      row('A001','Person Two','Parent Two','L&T',2),
      row('B001','Same Person','Same Parent','RAYZON'),
      row('B002','Same Person','Same Parent','PETRONET',0,1),
      row('E001','Missing Unit','Parent Three','',2),
      row('E001','Missing Unit','Parent Three','L&T',0,1),
      row('D004','Code Change Test','Parent Four','RAYZON')
    ]);
    const db=await createDatabase(root);
    importer.importWorkbook(file,db);
    const reviews=db.getEmployeeIdentityReviews();
    const a=reviews.find(r=>r.incoming.incoming_employee.employee_code==='A001');
    const b=reviews.find(r=>r.incoming.incoming_employee.employee_code==='B002');
    db.resolveEmployeeIdentityReview({reviewId:a.id,resolution:'Different Employees',newEmployeeCode:'A002'});
    db.resolveEmployeeIdentityReview({reviewId:b.id,resolution:'Same Employee',employeeId:b.candidates[0].id});
    db.updateEmployee({original_employee_code:'E001',employee_code:'E001',unit:'PETRONET',fill_missing_unit:true});
    db.updateEmployee({original_employee_code:'D004',employee_code:'D005'});
    db.recalculateReviews();
    const data=preview(db,file);
    assert.equal(data.summary.duplicate,true);
    assert.equal(data.reconciliation.reconciliationCases.length,1);
    assert.equal(data.reconciliation.reconciliationCases[0].issue.unit,'');
    assert.equal(data.reconciliation.unchanged.length,6);
    const snapshot=()=> {
      const s=db.getState();
      return JSON.stringify({
        employees:s.employees,issues:s.uniformIssues,imports:s.imports,
        identity:db.getEmployeeIdentityReviews(),deductions:s.salaryDeductions,aliases:s.employeeCodeAliases
      });
    };
    assert.equal(db.getState().uniformIssues.length,7);
    assert.equal(db.getState().uniformIssues.reduce((n,i)=>n+Number(i.quantity),0),9);
    assert.equal(db.getState().employees.length,5);
    const before=snapshot();
    const chosenAction={reconciliationActions:{[data.reconciliation.reconciliationCases[0].incomingIndex]:'insert'}};
    const repeat=importer.importWorkbook(file,db,chosenAction);
    assert.equal(repeat.duplicate,true);
    assert.equal(repeat.insertedDistributions,0);
    assert.equal(repeat.updatedDistributions,0);
    assert.equal(snapshot(),before);
    const desktop=await commitViaDesktop(db,data,chosenAction);
    assert.equal(desktop.duplicate,true);
    assert.equal(desktop.updatedDistributions,0);
    assert.equal(snapshot(),before);
    await verifyRenderer(data);
    db.upsertPolicy({unit:'PETRONET',item_name:'Shirt',yearly_entitlement:0,item_cost:25});
    db.recalculateReviews();
    const approval=db.getReviewQueueStage2('E001').find(r=>r.item_name==='Shirt');
    db.updateReview({id:approval.id,status:'Completed',approved_by:'Test',reason:'Fixture',quantity_decisions:{deduct:2,waive:0,hold:0}});
    const approved=snapshot();
    assert.equal(importer.importWorkbook(file,db).duplicate,true);
    assert.equal(snapshot(),approved);
    assert.equal(db.getState().salaryDeductions.find(r=>r.employee_code==='E001').amount,50);
    const restarted=await createDatabase(root);
    assert.equal(restarted.getState().uniformIssues.length,7);
    assert.equal(restarted.getState().uniformIssues.find(r=>r.employee_code==='E001'&&r.item_name==='Shirt').unit,'PETRONET');
    console.log('PASS: seven-row Windows fixture, rename/link/repair, exact replay through both import paths, finalized payroll and restart');

    // Explicit new-batch and genuinely changed workbook remain functional.
    const other=path.join(root,'other');fs.mkdirSync(other);
    const d=await createDatabase(other);
    const f=workbook(other,'new-batch',[row('Z001','Batch Person','Batch Parent','Unit A')]);
    importer.importWorkbook(f,d);
    assert.equal(importer.importWorkbook(f,d,{forceDuplicateAsNew:true}).insertedDistributions,1);
    assert.equal(d.getState().uniformIssues.length,2);
    const changeDir=path.join(root,'changed');fs.mkdirSync(changeDir);
    const changedDb=await createDatabase(changeDir);
    const original=workbook(changeDir,'change',[row('Y001','Changed Person','Changed Parent','Unit A')]);
    importer.importWorkbook(original,changedDb);
    workbook(changeDir,'change',[row('Y001','Changed Person','Changed Parent','Unit A',3)]);
    const changed=preview(changedDb,original);
    assert.equal(changed.summary.duplicate,false);
    assert.throws(()=>importer.importWorkbook(original,changedDb),/Resolve the changed distribution/);
    const candidate=changed.reconciliation.reconciliationCases[0];
    assert.equal(importer.importWorkbook(original,changedDb,{reconciliationActions:{[candidate.incomingIndex]:'update:'+candidate.candidates[0].id}}).updatedDistributions,1);
    assert.equal(changedDb.getState().uniformIssues[0].quantity,3);
    assert.equal(changedDb.getState().uniformIssues.length,1);
    console.log('PASS: explicit repeat-as-new inserts new rows; changed workbook still requires reconciliation');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
