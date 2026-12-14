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
  const views=createViewSource(session,{overview:Promise.resolve(initial),balances:loans},read);
  assert.deepEqual(await views.load('overview'),{...initial,period:undefined}); assert.deepEqual(requests,[]);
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
  const fallback=createViewSource(session,{balances:Promise.resolve(null)},read);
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
  const snapshot={session,day,daily:{returned:1},stock:[],patients:[],reference:{items:[{id:'a'}]},
    loans:[['p',[{itemId:'a',borrowedQty:4,returnedQty:4}]]]};
  requests.length=0;
  const live=createViewSource(session,{live:Promise.resolve(snapshot)},async(key,date,signal)=>{
    requests.push(key);
    signal.throwIfAborted();
    return key==='changes'?{...snapshot,reference:null,loans:[],daily:{returned:5}}:snapshot;
  });
  const pages=await Promise.all(['overview','issue','collection','inventory','warehouse','settings'].map(t=>live.load(t)));
  assert.ok(pages.every(p=>p===pages[0]&&p.loans.get('p')[0].borrowedQty===4));
  assert.deepEqual(requests,[]);
  live.invalidate('collectDischarge');
  const [fresh,other]=await Promise.all([live.load('collection'),live.load('issue')]);
  assert.deepEqual(requests,['changes']);
  assert.equal(fresh.loans.size,0); assert.equal(fresh.daily.returned,5);
  assert.equal(fresh.items,pages[0].items); assert.equal(other,fresh);
  live.invalidate('saveInventory');
  await live.load('inventory');
  assert.deepEqual(requests,['changes']);
  live.invalidate('saveCatalog');
  await live.load('settings');
  assert.deepEqual(requests,['changes','live']);
  const stale=createViewSource(session,{live:Promise.resolve({...snapshot,session:{id:'wrong',role:'ADMIN'}})},read);
  await assert.rejects(stale.load('issue'),/hết hạn/);
  const broken=createViewSource(session,{live:Promise.resolve({...snapshot,loans:null})},read);
  await assert.rejects(broken.load('collection'),/Chưa nhận đủ/);
  const earlier=live.load('warehouse');
  await earlier;
  live.invalidate('saveIssue');
  const late=live.load('issue');
  live.clear();
  await assert.rejects(late,{name:'AbortError'});
  console.log('Scoped reads, reuse, period filters, refresh after writes, session isolation, expiry and retry passed');
})()
