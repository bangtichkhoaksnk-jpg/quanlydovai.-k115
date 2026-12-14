// Use the real TypeScript reconciliation and pagination code with a private fixture.
const ts=require('typescript'),fs=require('node:fs'),assert=require('node:assert/strict');
const modules={};
const read=name=>{
  if(modules[name])return modules[name];
  const src=fs.readFileSync('lib/'+name.replace('./','')+'.ts','utf8');
  const code=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const out=modules[name]={};
  new Function('require','exports',code)(read,out);
  return out;
};
const db={
  from(table){
    assert.equal(table,'warehouse_transactions');
    const query={
      select(){return query},order(){return query},eq(){return query},range(start,end){query.start=start;query.end=end;return query},
      async abortSignal(){
        const start=query.start;
        const len=Math.min(37,query.end-start+1,221-start);
        return {count:221,data:Array.from({length:len},(_,i)=>({id:i+start}))};
      }
    };
    return query;
  }
};
modules['@/lib/supabase']={db:()=>db};
const signal=new AbortController().signal;
const {parseLive,verifyChildren}=read('./loan-summary');
const {historyPage}=read('./history-page');
(async()=>{
  const day='2026-12-14';
  const snapshot={day,version:1,patients:[{id:'p',status:'ACTIVE',episode:null,collection_revision:0}],
    stock:[{item_id:'a',quantity:5,catalog_items:{}}],balances:{version:1,count:1,rows:[['p','a',3]]},
    reference:{items:[],settings:[],staff:[],departments:[],packages:[],packageItems:[]},
    overview:{admitted:1,discharged:0,linen:5,supply:0,returned:2,lost:0}};
  assert.deepEqual(parseLive(snapshot,day,true).loans,[['p',[{itemId:'a',borrowedQty:3,returnedQty:3}]]]);
  const noRef={...snapshot,reference:null};
  assert.deepEqual(parseLive(noRef,day,false).loans,parseLive(snapshot,day,true).loans);
  for(const invalid of [noRef,{day:'2025-01-01'},{patients:[]},{stock:[{}]},{overview:{}},
    {balances:{version:1,count:2,rows:[['p','a',3]]}},
    {balances:{version:1,count:1,rows:[['p','a',-1]]}},
    {balances:{version:1,count:2,rows:[['p','a',3],['p','a',7]]}}]){
    assert.throws(()=>parseLive({...snapshot,...invalid},day,true));
  }
  assert.throws(()=>verifyChildren([{detail_count:[{count:2}],lines:[{id:'a'}]}],'lines'));
  assert.throws(()=>verifyChildren([{detail_count:[{count:2}],lines:[{id:'a'},{id:'a'}]}],'lines'));
  const middle=await historyPage('transactions',1,'','',signal);
  assert.equal(middle.rows.length,100);
  assert.equal(middle.rows[0].id,100);
  assert.equal(middle.rows[99].id,199);
  const end=await historyPage('transactions',2,'','',signal);
  assert.equal(end.total,221);
  assert.equal(end.rows.length,21);
  await assert.rejects(historyPage('transactions',-1,'','',signal));
  console.log('Snapshot validation, truncated children, database caps and last page checked.');
})()
