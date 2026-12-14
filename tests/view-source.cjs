// node tests/view-source.cjs. Synthetic records, no network or credentials.
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const ts=require('typescript');
const source={};
const compiled=ts.transpileModule(readFileSync('lib/view-source.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText;
new Function('require','exports',compiled)(()=>({}),source);
const {createViewSource,localDay}=source;
const session={id:'demo',role:'ADMIN'},day=localDay();
(async()=>{
  const requests=[];
  async function read(key,date,signal,period){
    requests.push(key);
    assert.equal(date,day);
    assert.ok(!signal.aborted);
    return {session,key,period};
  }
  const initial={session,day};
  const loans={then:resolve=>resolve({session,day,loans:[['patient',[{borrowedQty:2}]]]})};
  const views=createViewSource(session,initial,read,loans);
  assert.equal(await views.load('overview'),initial);
  const [issue,collection]=await Promise.all(['issue','collection','inventory','warehouse'].map(tab=>views.load(tab)));
  assert.equal(issue.loans.get('patient')[0].borrowedQty,2);
  assert.equal(issue.loans,collection.loans);
  assert.deepEqual(requests,['desk']);
  assert.deepEqual((await views.load('tracking')).period,{from:day,to:day});
  assert.deepEqual((await views.load('reports')).period,{from:day.slice(0,7)+'-01',to:day});
  requests.length=0;
  views.invalidate('receiveStock');
  await Promise.all(['issue','overview','tracking','warehouse','reports'].map(tab=>views.load(tab)));
  assert.deepEqual(requests,['desk','reports']);
  requests.length=0;
  views.invalidate('collectDischarge');
  await views.load('collection');
  await views.load('overview');
  await views.load('tracking');
  assert.deepEqual(requests,['desk','balances','overview','tracking']);
  views.clear();
  const pending=views.load('issue');
  views.clear();
  await assert.rejects(pending,{name:'AbortError'});
  const wrong=createViewSource(session,null,async()=>({session:{...session,role:'STAFF'}}));
  await assert.rejects(wrong.load('reports'),/hết hạn/);
  const fallback=createViewSource(session,null,read,Promise.resolve(null));
  assert.equal((await fallback.get('balances')).key,'balances');
  const clock=Date.now;
  try{
    const old=await views.get('desk');
    Date.now=()=>clock()+21000;
    assert.notEqual(old,await views.get('desk'));
  }finally{Date.now=clock}
  let attempts=0;
  const unstable=createViewSource(session,null,async()=>{
    if(++attempts===1)throw new TypeError('offline');
    return {session};
  });
  await unstable.load('overview');
  assert.equal(attempts,2);
  console.log('Scoped reads, reuse, period filters, refresh after writes, session isolation, expiry and retry passed');
})()
