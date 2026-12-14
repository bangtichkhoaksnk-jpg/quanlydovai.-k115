// Run with node tests/guard-writes.cjs. No network or real records.
const ts=require('typescript'),fs=require('node:fs'),assert=require('node:assert/strict');
const code=ts.transpileModule(fs.readFileSync('app/api/action/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
let mode,ops;
const db={
 rpc:async()=>{ops.push('rpc');return mode==='network'?{error:{message:'timeout'}}:{}},
 from(table){
  const q={
    data:table==='warehouse_stock'?[{item_id:'a',quantity:mode==='shortage'?0:3}]:table==='catalog_items'?[{id:'a'}]:null,
    select(){return q},in(){return q},eq(){return q},maybeSingle(){return q},
    single(){if(!q.data)q.data={id:'x'};return q},
    insert(rows){ops.push('create '+table);q.data={id:'x',slip_no:'x'};q.count=rows.length;
      if(mode==='partial'&&table==='issue_items')q.count=0;
      if(mode==='backup'&&table==='audit_logs')q.error={message:'unavailable'};
      return q},
    delete(){ops.push('delete '+table);return q}
  };
  return q;
 }
};
const mocks={'next/server':{after:()=>{}},'@/lib/supabase':{db:()=>db},'@/lib/supabase/server':{createClient:async()=>db},'@/lib/auth':{requireSession:async()=>({fullName:'demo'})},'@/lib/http':{ok:data=>({data}),fail:error=>({error})}};
const route={};new Function('require','exports',code)(x=>mocks[x],route);
(async()=>{
 for(mode of ['shortage','network','partial','ok','backup']){
  ops=[];
  const result=await route.POST({json:async()=>mode==='backup'?{action:'deleteLoss',lossId:'x'}:
    {action:'saveIssue',medicalCode:'demo',fullName:'demo',departmentId:'d',issueDate:'2026-12-14',admissionDate:'2026-12-14',issuer:'demo',items:[{itemId:'a',quantity:1}]}});
  assert.equal(!!result.error,mode!=='ok',mode);
  assert(!ops.some(x=>x.startsWith('delete')));
  if(mode==='shortage')assert.deepEqual(ops,[]);
  if(mode==='network')assert.deepEqual(ops,['create patients','rpc']);
  if(mode==='partial')assert.match(result.error.message,/Kho đã trừ/);
  if(mode==='backup')assert.deepEqual(ops,['create audit_logs']);
  console.log(mode,'passed');
 }
})()
