type Row = Record<string,any>;
type Page = {rows:Row[],total:number};
type Batch = {session:Row,pages:Record<string,Page>};
const changed = 'Dữ liệu thay đổi trong khi tải. Vui lòng đồng bộ lại.';

const active=['patients','items','departments','issues','issueLines','collections','collectionLines'];
const classic=[...active,'stock','staff','packages','packageItems','inventories','inventoryLines','losses'];
export const screens:Record<string,string[]>={
  desk:['patients','staff','stock','items','departments','packages','packageItems'],
  stocktakes:['items','inventories','inventoryLines'],
  classic,classicAdmin:[...classic,'transactions'],
  overview:['patients','items','departments','todayIssued','todayReturned','losses'],
  balances:['issues','issueLines','collections','collectionLines'],
  issue:[...active,'stock','staff','packages','packageItems'],
  collection:[...active,'staff'],
  warehouse:['stock','items','staff','patients'],
  inventory:[...active,'staff','inventories','inventoryLines'],
  losses:['staff','items','losses'],
  tracking:['patients','departments'],
  reports:['items','issues','issueLines','transactions'],
  settings:['departments','staff','items','packages','packageItems']
};

export async function readDashboard(fetchPage:(query:string)=>Promise<Batch>,screen?:string,day?:string) {
  const data:Row = {};
  const totals = new Map<string,number>();
  const seen = new Map<string,Set<string>>();
  let query = new URLSearchParams({v:'2'});
  if(screen){
    for(const key of ['settings',...screens[screen]])query.set(key,'0');
  }
  do {
    const {session,pages} = await fetchPage(query.toString()+(screen?'&screen='+screen+'&day='+day:''));
    if (data.session && (data.session.id!==session.id || data.session.role!==session.role)) throw new Error(changed);
    data.session=session;
    for (const key of query.keys()) if(key!=='v' && !pages[key]) throw new Error(changed);
    query = new URLSearchParams({v:'2'});
    for (const [key,{rows,total}] of Object.entries(pages)) {
      if (totals.has(key) && totals.get(key)!==total) throw new Error(changed);
      totals.set(key,total);
      const ids=seen.get(key) || new Set<string>();
      seen.set(key,ids);
      const list:Row[] = data[key] ??= [];
      for (const row of rows) {
        const id=key==='packageItems'?row.package_id+'/'+row.item_id:
          key==='settings'?row.key:key==='stock'?row.item_id:row.id;
        if (id==null || ids.has(id)) throw new Error(changed);
        ids.add(id);
        list.push(row);
      }
      if (list.length>total || (!rows.length && list.length<total)) throw new Error(changed);
      if (list.length<total) query.set(key,String(list.length));
    }
  } while(query.size>1);

  const items=new Map<string,Row>((data.items||[]).map((r:Row)=>[r.id,r]));
  function join(parent:string,lines:string,field:string,fk:string) {
    if(!data[parent]&&!data[lines])return;
    const parents=new Map<string,Row>();
    for (const row of data[parent]) { row[field]=[]; parents.set(row.id,row); }
    for (const row of data[lines]) {
      const header=parents.get(row[fk]);
      if (!header) throw new Error(changed);
      row.catalog_items=items.get(row.item_id) || null;
      header[field].push(row);
    }
    delete data[lines];
  }
  join('issues','issueLines','issue_items','slip_id');
  join('collections','collectionLines','collection_items','collection_id');
  join('inventories','inventoryLines','inventory_items','inventory_id');
  const stock:Row[]=data.stock||[];
  const sum=(type:string)=>stock.filter(r=>r.catalog_items?.item_type===type).reduce((n,r)=>n+Number(r.quantity),0);
  data.summary={
    activePatients:(data.patients||[]).filter((r:Row)=>r.status==='ACTIVE').length,
    totalLinen:sum('LINEN'),totalSupply:sum('SUPPLY'),
    lowCount:stock.filter(r=>Number(r.quantity)<=Number(r.warning_level)).length,
    outCount:stock.filter(r=>Number(r.quantity)<=0).length
  };
  if(screen==='overview'){
    data.day=day;
    for(const line of data.todayIssued)line.catalog_items=items.get(line.item_id);
  }
  if(data.issues && data.collections){
    for(const name of ['issues','collections']){
      const index=new Map<string,Row[]>();
      for(const row of data[name]){
        if(!index.has(row.patient_id))index.set(row.patient_id,[]);
        index.get(row.patient_id)!.push(row);
      }
      data[name+'ByPatient']=index;
    }
  }
  return data;
}

export async function fetchScreen(screen:string,day:string,signal:AbortSignal,period?:{from:string,to:string}){
  const compact=screen==='live'||screen==='changes';
  const params=new URLSearchParams({v:compact?'4':'3',screen,day});
  if(screen==='reports' && period){params.set('summary','1');params.set('reportVersion','2')}
  if(period){params.set('from',period.from);params.set('to',period.to)}
  const res=await fetch('/api/data?'+params,{credentials:'same-origin',cache:'no-store',signal});
  if(res.status===401)throw new Error('Phiên đăng nhập đã hết hạn.');
  if(res.status===403)throw new Error('Chỉ người quản lý được mở mục này.');
  if(!res.ok)throw new Error('Không tải được dữ liệu ('+res.status+'). Hãy thử lại.');
  let result;
  try { result=await res.json(); }
  catch {
    signal.throwIfAborted();
    throw new Error('Kết nối bị ngắt khi tải dữ liệu. Vui lòng đồng bộ lại.');
  }
  if(!result.complete){
    if(result.changed)throw new Error(changed);
    throw new Error('Chưa nhận đủ dữ liệu. Vui lòng đồng bộ lại.');
  }
  if(screen==='reports'&&result.report){
    const {report,ledger}=result;
    if(report.version!==2||report.integral!==true||!Number.isSafeInteger(report.slips)||
       !Array.isArray(report.regular)||!Array.isArray(report.urgent)||!Array.isArray(ledger?.rows)||
       !Number.isSafeInteger(ledger.total)||ledger.rows.length!==Math.min(100,ledger.total))throw new Error(changed);
    return {session:result.session,report,ledger,settings:report.settings};
  }
  if(compact){
    if(result.day!==day||!Array.isArray(result.loans)||!Array.isArray(result.patients)||!Array.isArray(result.stock)||!result.daily)throw new Error(changed);
    return result as Row;
  }
  let i=0;
  const data=await readDashboard(async ()=>{
    signal.throwIfAborted();
    const pages=result.batches[i++];
    if(!pages)throw new Error(changed);
    return {session:result.session,pages};
  },screen,day);
  if(i!==result.batches.length)throw new Error(changed);
  if(result.ledger)data.ledger=result.ledger;
  return data;
}

// Reuse the same readmission and return rules on the server and in the browser.
function rowTime(row:Row,dateKey:string){
 const raw=row?.created_at||row?.[dateKey];
 if(!raw)return 0;
 const text=String(raw);
 return new Date(text.includes('T')?text:text+'T23:59:59').getTime();
}
function currentEpisodeCutoff(data:Row,patientId:string){
 const completed=(data.collectionsByPatient.get(patientId)||[]).filter((c:Row)=>c.patient_id===patientId&&Boolean(c.discharged)).sort((a:Row,b:Row)=>rowTime(b,'collection_date')-rowTime(a,'collection_date'))[0];
 return completed?rowTime(completed,'collection_date'):null;
}
export function borrowedFor(data:Row,patientId:string){
 if(data.loans)return data.loans.get(patientId)||[];
 const cutoff=currentEpisodeCutoff(data,patientId);
 const result=new Map<string,number>();
 (data.issuesByPatient.get(patientId)||[]).filter((s:Row)=>s.patient_id===patientId&&(cutoff===null||rowTime(s,'issue_date')>cutoff)).forEach((s:Row)=>(s.issue_items||[]).forEach((x:Row)=>result.set(x.item_id,(result.get(x.item_id)||0)+Number(x.quantity))));
 (data.collectionsByPatient.get(patientId)||[]).filter((c:Row)=>c.patient_id===patientId&&(cutoff===null||rowTime(c,'collection_date')>cutoff)).forEach((c:Row)=>(c.collection_items||[]).forEach((x:Row)=>result.set(x.item_id,(result.get(x.item_id)||0)-Number(x.returned_qty))));
 return [...result].filter(x=>x[1]>0).map(([itemId,qty])=>({itemId,borrowedQty:qty,returnedQty:qty}));
}

export function compactLoans(data:Row){
  const ids=new Set<string>(data.issuesByPatient.keys());
  return Array.from(ids,id=>[id,borrowedFor(data,id)] as const);
}
