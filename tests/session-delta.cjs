// Node 24. No network, secrets or patient data.
const fs=require('node:fs'),assert=require('node:assert/strict'),ts=require('typescript');
function load(name,modules){
  const source=fs.readFileSync('lib/'+name+'.ts','utf8');
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const out={};
  new Function('require','exports',outputText)(key=>modules[key],out);
  return out;
}
async function run(){
  process.env.LINEN_LIVE_V1=process.env.LINEN_DELTA_V2='on';
  let valid=true,active=true,id='one',role='STAFF',token='local-only',lookups=0;
  const client={
    auth:{
      getSession:async()=>({data:{session:{access_token:token,user:{id:'untrusted',role:'ADMIN'}}}}),
      getUser:async jwt=>{assert.equal(jwt,token);return {data:{user:valid?{id:'one',email:'staff@example.invalid'}:null}}}
    },
    rpc:async name=>{
      lookups++;
      assert.equal(name,'linen_current_profile_v2');
      return {data:{id,full_name:'Test',active,role}};
    }
  };
  const auth=load('auth',{'@/lib/supabase/server':{createClient:async()=>client}});
  assert.equal((await auth.requireSession()).role,'STAFF');
  await assert.rejects(auth.requireSession(true),/FORBIDDEN/);
  role='ADMIN';assert.equal((await auth.requireSession(true)).id,'one');
  id='other';assert.equal(await auth.getSession(),null);
  id='one';active=false;assert.equal(await auth.getSession(),null);
  active=true;valid=false;assert.equal(await auth.getSession(),null);
  valid=true;token='';const n=lookups;
  assert.equal(await auth.getSession(),null);assert.equal(lookups,n);

  const codec=await import('../lib/linen-snapshot.ts');
  const {createViewSource,localDay}=load('view-source',{'./linen-snapshot':codec,'./dashboard-data':{}});
  const session={id:'one',role:'STAFF'},day=localDay();
  const payload={stock:[],reference:{settings:[],items:[],staff:[],departments:[],packages:[],packageItems:[]}};
  const hashes={};
  const wire={day,version:2,fields:[],items:[],patients:0,count:0,sequence:[],
    overview:{admitted:0,discharged:0,linen:0,supply:0,returned:0,lost:0},parts:{}};
  for(const [key,v] of Object.entries(payload)){
    const text=JSON.stringify(v);
    hashes[key]=require('node:crypto').createHash('sha256').update(text).digest('hex');
    wire.parts[key]=[hashes[key],text];
  }
  const saved=globalThis.fetch,clock=Date.now;
  try{
    const calls=[];
    let nextUser=session,bad=false;
    globalThis.fetch=async (path,options)=>{
      assert.equal(options.method,'POST');assert.equal(path,'/api/data');
      const {seen}=JSON.parse(options.body);
      calls.push(seen);
      const copy=structuredClone(wire);
      for(const key of Object.keys(seen))copy.parts[key][1]=null;
      if(bad)copy.parts.stock[0]='b'.repeat(64);
      return Response.json({complete:true,day,wire:copy,session:nextUser});
    };
    const source=createViewSource(session,{delta:Promise.resolve({day,session,wire})});
    const first=await source.load('overview');
    for(const tab of ['issue','inventory','collection','warehouse'])assert.equal(source.peek(tab),first);
    assert.equal(calls.length,0);
    source.invalidate('collectDischarge');
    assert.equal(source.peek('issue'),undefined);
    await Promise.all([source.load('issue'),source.load('overview')]);assert.deepEqual(calls,[hashes]);
    source.refresh();await source.load('issue');assert.deepEqual(calls.at(-1),hashes);
    Date.now=()=>clock()+25000;
    assert.equal(source.peek('collection'),undefined);
    await source.load('issue');assert.deepEqual(calls.at(-1),hashes);
    source.invalidate('saveIssue');bad=true;
    await assert.rejects(source.load('issue'),/Chưa nhận đủ/);
    bad=false;await source.load('issue');assert.deepEqual(calls.at(-1),{});
    source.refresh();nextUser={id:'other',role:'STAFF'};
    await assert.rejects(source.load('overview'),/hết hạn/);
    nextUser=session;await source.load('issue');assert.deepEqual(calls.at(-1),{});
    console.log('PASS user verification, ADMIN guard, hash-only refresh, warm navigation, TTL, integrity, session isolation');
  }finally{globalThis.fetch=saved;Date.now=clock}
}
run().catch(error=>{console.error(error);process.exitCode=1});
