// Run only against disposable local PostgreSQL. Requires pg@8.16.3 (test harness).
// The harness creates an isolated database and never connects to a hosted URL.
const fs=require('node:fs'), assert=require('node:assert/strict');
const {Client}=require('pg');
const {randomUUID}=require('node:crypto');
const day='2026-12-14';
const connect=async database=>{
  const c=new Client({host:'127.0.0.1',port:Number(process.env.PGPORT),user:process.env.PGUSER,
    password:process.env.PGPASSWORD,database,ssl:false});
  await c.connect();
  return c;
};
const one=async(c,q,v=[])=>(await c.query(q,v)).rows[0];
const exec=async(c,name,p)=>(await one(c,'select public.'+name+'($1::jsonb) as x',[JSON.stringify(p)])).x;
const run=async()=>{
  assert.equal(process.env.LINEN_DISPOSABLE_DB,'yes');
  const admin=await connect('postgres');
  assert.equal((await one(admin,"select count(*)::int as n from pg_roles where rolname in ('authenticated','anon','service_role')")).n,0);
  const name='linen_test_'+randomUUID().replaceAll('-','');
  await admin.query('create database '+name);
  const c=await connect(name);
  const clients=[c];
  try{
    await c.query(`
      create role authenticated;
      create role anon;
      create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key,email text);
      create function auth.uid() returns uuid language sql stable as $$
        select current_setting('request.jwt.claim.sub',true)::uuid
      $$;
      grant usage on schema auth to authenticated;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
      create table storage.objects(bucket_id text,name text);
      create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
      set timezone='UTC';
    `);
    await c.query(fs.readFileSync('supabase/schema.sql','utf8'));
    for(const file of fs.readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).sort()){
      const sql=fs.readFileSync('supabase/migrations/'+file,'utf8').trim();
      if(sql)await c.query(sql);
    }
    await c.query('grant select on all tables in schema public to service_role; update warehouse_stock set quantity=100;');
    const staff=[];
    for(let i=0;i<3;i++){
      const id=randomUUID(), email=id+'@example.invalid';
      await c.query("insert into user_invites(email,full_name,role,active) values($1,'Test','STAFF',$2)",[email,i!==2]);
      await c.query('insert into auth.users(id,email) values($1,$2)',[id,email]);
      const user=await connect(name);
      staff.push(user);clients.push(user);
      await user.query("set role authenticated; set request.jwt.claim.sub='"+id+"'");
    }
    const service=await connect(name); clients.push(service);
    await service.query('set role service_role');
    const [a,b,disabled]=staff;
    const catalog=(await c.query('select id from catalog_items order by code')).rows;
    const item=catalog[0].id, other=catalog[1].id;
    const departmentId=(await one(c,'select id from departments limit 1')).id;
    const live=async(ref=true)=>(await one(service,'select public.dashboard_linen_live_v1($1,$2,true) as data',[day,ref])).data;
    const issue=(client,n,extra={})=>exec(client,'linen_issue_v1',{
      medicalCode:'SYNTH',fullName:'Demo',admissionDate:day,departmentId,issueDate:day,issuer:'Test',slipNo:randomUUID(),
      items:[{itemId:item,quantity:n}],...extra
    });
    const state=async()=>await one(c,`select
      (select sum(quantity)::int from warehouse_stock where item_id=$1) as stock,
      (select coalesce(sum(qty),0)::int from private.linen_loan_rows_v1(null) where item_id=$1) as loan,
      (select coalesce(sum(returned_qty),0)::int from collection_items where item_id=$1) as returned,
      (select coalesce(sum(quantity),0)::int from losses where item_id=$1) as lost,
      (select count(*)::int from collections) as collections,
      (select count(*)::int from issue_slips) as slips,
      (select count(*)::int from warehouse_transactions) as ledger`,[item]);
    const check=async(...expected)=>assert.deepEqual(Object.values(await state()),expected);
    await assert.rejects(a.query('select public.dashboard_active_loans_v1()'),/permission denied/);
    await assert.rejects(issue(disabled,1),/UNAUTHORIZED/);
    const original=await issue(a,4);
    assert.equal(original.appended,false);
    const patientId=(await live()).patients[0].id;
    const collect=(client,borrowedQty,returnedQty,discharged,episode=null,collectionRevision=0)=>exec(client,'linen_collect_v1',{
      patientId,date:day,collector:'Test',discharged,episode,collectionRevision,
      items:[{itemId:item,borrowedQty,returnedQty}]
    });
    await check(96,4,0,0,0,1,1);
    const extra={patientId,episode:null};
    const added=await Promise.all([issue(a,2,extra),issue(b,3,extra)]);
    assert.ok(added.every(x=>x.appended&&x.slipNo===original.slipNo));
    await check(91,9,0,0,0,1,3);
    const parallel=await Promise.allSettled([collect(a,9,4,false),collect(b,9,4,false)]);
    assert.equal(parallel.filter(x=>x.status==='fulfilled').length,1);
    assert.match(parallel.find(x=>x.status==='rejected').reason.message,/đã thay đổi/);
    // Old behavior records a shortage on a partial collection, yet only actual
    // returns reduce outstanding quantity. Do not reinterpret historic losses.
    await check(91,5,4,5,1,1,3);
    const exit=await collect(b,5,5,true,null,1);
    await check(91,0,9,5,2,1,3);
    await assert.rejects(issue(a,1,extra),/đã thay đổi/);
    const again=await issue(a,5);
    assert.ok(again.reAdmitted&&!again.appended&&again.slipNo!==original.slipNo);
    await assert.rejects(collect(b,5,5,true),/Đợt điều trị/);
    await assert.rejects(collect(a,5,6,false,exit.collectionId,2),/đã thay đổi/);
    await check(86,5,9,5,2,2,4);
    const snap=await live();
    assert.equal(snap.patients[0].episode,exit.collectionId);
    assert.deepEqual(snap.overview,{admitted:1,discharged:0,linen:14,supply:0,returned:9,lost:5});
    assert.deepEqual(snap.balances.rows,[[patientId,item,5]]);
    assert.deepEqual((await live(false)).balances,snap.balances);
    assert.equal((await live(false)).reference,null);
    await assert.rejects(issue(b,200,{medicalCode:'NO-STOCK'}),/KHÔNG ĐỦ/);
    assert.equal((await live()).patients.length,1);
    // Crash after the stock operation and after the collection header.
    await c.query("alter table issue_items add constraint synthetic_fault check(quantity<>77)");
    await assert.rejects(issue(a,77,{medicalCode:'ROLLBACK'}),/synthetic_fault/);
    await c.query("alter table collection_items add constraint synthetic_return_fault check(returned_qty<>1)");
    await assert.rejects(collect(b,5,1,true,exit.collectionId,2),/synthetic_return_fault/);
    await check(86,5,9,5,2,2,4);
    assert.equal((await live()).patients.length,1);
    await c.query('alter table issue_items drop constraint synthetic_fault; alter table collection_items drop constraint synthetic_return_fault;');
    await a.query("select apply_stock_transaction($1::jsonb,'EMERGENCY_ISSUE',$2,$3,null,'Test',null)",[JSON.stringify([{itemId:item,quantity:2}]),day,patientId]);
    await check(84,5,9,5,2,2,5);
    const race=await Promise.allSettled([issue(a,80,{medicalCode:'X'}),issue(b,80,{medicalCode:'Y'})]);
    assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
    await check(4,85,9,5,2,3,6);
    await Promise.all([issue(a,1,{medicalCode:'SAME'}),issue(b,1,{medicalCode:'SAME'})]);
    await check(2,87,9,5,2,4,8);
    // Hold the row while an issue commits, leaving the second session with a stale form.
    await a.query('begin');
    await issue(a,1,{patientId,episode:exit.collectionId});
    const wait=assert.rejects(collect(b,5,5,true,exit.collectionId,2),/đã thay đổi/);
    await a.query('commit');await wait;
    await check(1,88,9,5,2,4,9);
    const zeros=await Promise.allSettled([collect(a,6,0,false,exit.collectionId,2),collect(b,6,0,false,exit.collectionId,2)]);
    assert.equal(zeros.filter(x=>x.status==='fulfilled').length,1);
    await check(1,88,9,11,3,4,9);
    console.log('PASS staff & RLS, append, readmission, partial returns, emergency, shortage, rollback, simultaneous edits');
    await c.query(`insert into patients(medical_code,full_name,admission_date)
        select 'TEST'||i,'Synthetic',date '2026-12-14' from generate_series(1,2101) i;
      insert into issue_slips(patient_id,issue_date,issuer,slip_no,created_at)
        select p.id,'2026-12-14','Test',p.medical_code||i, timestamp '2026-12-01'+i*interval '1 day'
        from patients p cross join generate_series(1,3) i where p.medical_code like 'TEST%';`);
    await c.query(`insert into issue_items(slip_id,item_id,quantity)
      select s.id,x.item,4 from issue_slips s cross join (values ($1::uuid),($2::uuid)) x(item) where s.slip_no like 'TEST%'`,[item,other]);
    await c.query(`insert into collections(patient_id,collection_date,collector,discharged,created_at)
      select id,'2026-12-14','Test',i=1,case when i=1 then timestamptz '2026-12-02 12:00Z' else timestamptz '2026-12-05 01:00Z' end
      from patients cross join generate_series(1,2) i where medical_code like 'TEST%';`);
    await c.query(`insert into collection_items(collection_id,item_id,borrowed_qty,returned_qty)
      select c.id,$1,4,2 from collections c join patients p on c.patient_id=p.id where medical_code like 'TEST%'`,[item]);
    await c.query('analyze');
    const {compactLoans}=await import('../lib/dashboard-data.ts');
    const old={};
    let bytes=0;
    for(const [headers,lines,fk] of [['issue_slips','issue_items','slip_id'],['collections','collection_items','collection_id']]){
      const groups=new Map(),index=new Map();
      const columns=headers==='issue_slips'?'issue_date':'collection_date,discharged';
      const qty=lines==='issue_items'?'quantity':'returned_qty';
      const parents=(await c.query('select h.id,h.patient_id,h.created_at,'+columns+' from '+headers+" h join patients p on p.id=h.patient_id where p.status='ACTIVE' order by h.created_at desc,h.id desc")).rows;
      const details=(await c.query('select id,item_id,'+fk+','+qty+'::float8 from '+lines+' order by id')).rows;
      bytes+=Buffer.byteLength(JSON.stringify([parents,details]));
      // PostgREST sends ISO strings. Native pg Date.toString() drops milliseconds.
      for(const h of JSON.parse(JSON.stringify(parents))){
        if(!groups.has(h.patient_id))groups.set(h.patient_id,[]);
        h[lines]=[];groups.get(h.patient_id).push(h);index.set(h.id,h);
      }
      for(const l of details)index.get(l[fk])?.[lines].push(l);
      old[headers==='issue_slips'?'issuesByPatient':'collectionsByPatient']=groups;
    }
    const baseline=compactLoans(old).flatMap(([p,rows])=>rows.map(r=>[p,r.itemId,r.borrowedQty])).sort((x,y)=>x[0].localeCompare(y[0]));
    const now=await live();
    assert.deepEqual(now.balances.rows,baseline);
    assert.equal(now.balances.count,4205);
    assert.equal(now.patients.length,2104);
    const stats=await one(c,`select (select sum(returned_qty)::int from collection_items) as returned,
     (select sum(quantity)::int from losses) as lost,(select sum(quantity)::int from warehouse_stock) as stock`);
    assert.equal(now.overview.returned,stats.returned);assert.equal(now.overview.lost,stats.lost);
    assert.equal(now.stock.reduce((n,r)=>n+r.quantity,0),stats.stock);
    const parityQuery=fs.readFileSync('tests/reconcile-live.sql','utf8')
      .replace("(now() at time zone 'Asia/Ho_Chi_Minh')::date","date '2026-12-14'");
    const report=(await service.query(parityQuery)).rows;
    assert.equal(report.length,4);
    assert.ok(report.every(r=>r.all_passed&&r.before_qty===r.after_qty));
    console.table(report.map(({kind,before_qty,after_qty,differences})=>({kind,before_qty,after_qty,differences})));
    const negativeControl=parityQuery.replace("(j#>>'{overview,returned}')::numeric","(j#>>'{overview,returned}')::numeric+1");
    assert.ok((await service.query(negativeControl)).rows.every(r=>!r.all_passed));
    const size=Buffer.byteLength(JSON.stringify(now.balances));
    console.log('PASS same stock, loans, returns, losses. Synthetic numbers:',{...stats,loan:baseline.reduce((n,x)=>n+x[2],0),
      patients:now.patients.length,balances:baseline.length,bytesBefore:bytes,bytesAfter:size});
  }finally{
    await Promise.all(clients.map(client=>client.end()));
    await admin.query('drop database '+name);
    await admin.query('drop role if exists authenticated,anon,service_role');
    await admin.end();
  }
};
run().catch(err=>{console.error(err);process.exitCode=1});
