import { db } from '@/lib/supabase';

type Row = Record<string, any>;
type Loan = {itemId:string;borrowedQty:number;returnedQty:number};
type Session = {id:string;fullName:string;role:string};

export function verifyChildren(headers:Row[],field:string) {
  const ids=new Set<string>();
  for(const header of headers){
    const count=header.detail_count?.[0]?.count;
    const lines=header[field];
    if(!Array.isArray(lines)||lines.length!==count)throw new Error('incomplete relation');
    for(const row of lines){
      if(!row.id||ids.has(row.id))throw new Error('duplicate detail');
      ids.add(row.id);
    }
    delete header.detail_count;
  }
}

function requireRows(rows:unknown, key:string) {
  if(!Array.isArray(rows)||rows.some(r=>!r?.[key])||
    new Set(rows.map(r=>r[key])).size!==rows.length)throw new Error('invalid snapshot');
}

// This read must not be combined with a different patient list. A missing or
// malformed result is never interpreted as zero loans, especially at discharge.
export function parseLive(data:Row,day:string,reference:boolean){
  if(data?.version!==1||data.day!==day)throw new Error('invalid version');
  requireRows(data.patients,'id');
  requireRows(data.stock,'item_id');
  if(data.patients.some((p:Row)=>p.status!=='ACTIVE'||!Object.hasOwn(p,'episode')||!Number.isSafeInteger(p.collection_revision)||p.collection_revision<0)||
    data.stock.some((r:Row)=>!Number.isFinite(r.quantity)||!r.catalog_items))throw new Error('invalid row');
  const patients=new Set(data.patients.map((p:Row)=>p.id));
  const totals=data.overview;
  for(const key of ['admitted','discharged','linen','supply','returned','lost']){
    if(!Number.isFinite(totals?.[key]))throw new Error('invalid daily summary');
  }
  const balances=data.balances;
  if(balances?.version!==1||!Array.isArray(balances.rows)||balances.count!==balances.rows.length)
    throw new Error('invalid loan summary');
  const loans=new Map<string,Loan[]>(),seen=new Set<string>();
  for(const [patient,item,quantity] of balances.rows){
    const key=patient+'/'+item;
    if(!patients.has(patient)||!item||!Number.isFinite(quantity)||quantity<=0||seen.has(key))throw new Error('invalid loan');
    seen.add(key);
    if(!loans.has(patient))loans.set(patient,[]);
    loans.get(patient)!.push({itemId:item,borrowedQty:quantity,returnedQty:quantity});
  }
  if(reference){
    for(const key of ['settings','items','staff','departments','packages','packageItems']){
      if(!Array.isArray(data.reference?.[key]))throw new Error('missing catalog');
    }
  }
  return {day,patients:data.patients,stock:data.stock,loans:[...loans],daily:totals,reference:data.reference};
}

// Server only. No process-wide cache. The credential stays in this server
// module and the active profile has already been verified by the caller.
export async function readLive(session:Session,day:string,reference:boolean,signal:AbortSignal){
  const start=Date.now();
  const {data,error}=await db().rpc('dashboard_linen_live_v1',{
    p_day:day,p_reference:reference,p_overview:true
  }).abortSignal(signal);
  signal.throwIfAborted();
  if(error)throw new Error('Chưa đối chiếu được số liệu. Vui lòng đồng bộ lại.');
  const result=parseLive(data,day,reference);
  console.info('dashboard_timing',{screen:reference?'live':'changes',readMs:Date.now()-start});
  return {...result,session};
}
