import { fetchScreen } from './dashboard-data';
import { unpackLive, fingerprints, type Parts } from './linen-snapshot';

async function fetchDelta(day:string,signal:AbortSignal,parts?:Parts){
  const res=await fetch('/api/data',{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({day,seen:fingerprints(parts)}),signal});
  if(res.status===401)throw new Error('Phiên đăng nhập đã hết hạn.');
  if(!res.ok)throw new Error('Chưa nhận đủ dữ liệu. Vui lòng đồng bộ lại.');
  const result=await res.json();
  if(!result?.complete||!result.wire||result.day!==day)throw new Error('Kết nối bị ngắt khi tải dữ liệu.');
  return result;
}

type Row=Record<string,any>;
type Entry={value?:Row,expires:number,request:Promise<Row>,controller:AbortController};
type Session={id:string;role:string};
export const localDay=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date());
export const periodFor=(tab:string,day:string)=>tab==='reports'?{from:day.slice(0,7)+'-01',to:day}:
  tab==='tracking'?{from:day,to:day}:undefined;

// One instance per mounted session. Only one period per view is kept in RAM.
// Do not persist hospital records in browser storage or share between users.
export type InitialData=Partial<Record<string,Promise<Row|null>>>;
export function createViewSource(user:Session,initial?:InitialData|null,read=fetchScreen){
  const delta=Boolean(initial?.delta);
  const live=delta||Boolean(initial?.live);
  const pending:InitialData=delta?{live:initial?.delta}:{...initial};
  let parts:Parts|undefined;
  let catalog:{until:number,rows:Row}|undefined;
  const entries=new Map<string,Entry>();
  let date=localDay();
  const initialUntil=Date.now()+20000;
  function clear(keys?:string[]){
    if(!keys){catalog=undefined;parts=undefined}
    for(const key of keys??Object.keys(pending))delete pending[key];
    for(const key of keys??Array.from(entries.keys())){
      entries.get(key)?.controller.abort();
      entries.delete(key);
    }
  }
  function get(key:string){
    const day=localDay();
    if(day!==date){clear();date=day}
    const existing=entries.get(key);
    if(existing && existing.expires>Date.now())return existing.request;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),45000);
    const entry:Entry={controller,expires:Infinity,request:Promise.resolve({})};
    const run=async()=>{
      if(pending[key] && Date.now()<initialUntil){
        const first=pending[key];
        delete pending[key];
        // A streamed server prop can be a thenable. Fall back to the authenticated
        // endpoint if that part of the response is interrupted.
        let deadline:ReturnType<typeof setTimeout>|undefined;
        const result=await Promise.race([
          Promise.resolve(first).catch(()=>null),
          new Promise<null>(resolve=>{deadline=setTimeout(()=>resolve(null),21000)})
        ]).finally(()=>clearTimeout(deadline));
        controller.signal.throwIfAborted();
        if(result?.day===day){
          if(key!=='balances')return result;
          if(Array.isArray(result.loans))return {session:result.session,loans:new Map(result.loans)};
        }
      }
      if(key==='live'&&delta)return fetchDelta(day,controller.signal,parts);
      if(key==='live'&&catalog&&catalog.until>Date.now()){
        const previous=catalog;
        const next=await read('changes',day,controller.signal);
        return {...next,reference:previous.rows,reused:true};
      }
      return read(key,day,controller.signal,periodFor(key,day));
    };
    entry.request=run().catch((err:Error)=>{
      if(!controller.signal.aborted && (err.message?.startsWith('Dữ liệu thay đổi')||
          err.message?.startsWith('Kết nối bị ngắt')||err instanceof TypeError))return run();
      throw err;
    }).then(async result=>{
      controller.signal.throwIfAborted();
      if(result.session.id!==user.id || result.session.role!==user.role){
        clear();
        throw new Error('Phiên đăng nhập đã hết hạn.');
      }
      if(key==='live'){
        if(delta){
          const decoded=await unpackLive(result.wire,day,parts);
          controller.signal.throwIfAborted();
          if(entries.get(key)!==entry)throw new DOMException('Aborted','AbortError');
          parts=decoded.parts;
          result={...decoded.snapshot,session:result.session};
        }
        if(result.day!==day||!Array.isArray(result.loans)||!result.reference||!result.daily)
          throw new Error('Chưa nhận đủ dữ liệu. Vui lòng đồng bộ lại.');
        if(!result.reused)catalog={until:Date.now()+20000,rows:result.reference};
        result={...result.reference,session:result.session,day,patients:result.patients,stock:result.stock,
          loans:new Map(result.loans),daily:result.daily};
      }
      entry.expires=key==='live'?Math.min(catalog!.until,Date.now()+20000):Date.now()+20000;
      const view:Row={...result,period:periodFor(key,day)};
      entry.value=view;
      return view;
    }).catch(err=>{
      if(entries.get(key)===entry){
        entries.delete(key);
        if(key==='live'&&delta)parts=undefined;
      }
      throw err;
    }).finally(()=>clearTimeout(timeout));
    entries.set(key,entry);
    return entry.request;
  }
  function invalidate(action:string){
    const affected:Record<string,string[]>={
      receiveStock:['desk','reports'],emergencyIssue:['desk','reports'],
      updatePatient:['desk','overview','tracking','losses'],
      saveIssue:['desk','overview','tracking','balances','reports','losses'],
      collectDischarge:['desk','overview','tracking','balances','losses'],
      saveLoss:['overview','losses'],deleteLoss:['overview','losses'],
      saveInventory:['stocktakes'],updateInventory:['stocktakes']
    };
    const keys=affected[action];
    if(live&&keys?.some(k=>['desk','overview','balances'].includes(k)))keys.push('live');
    clear(keys);
  }
  const shared=(tab:string)=>live&&['overview','issue','collection','inventory','warehouse','settings'].includes(tab);
  function peek(tab:string){
    if(!delta||date!==localDay())return;
    const entry=entries.get(shared(tab)?'live':tab);
    return entry&&entry.expires>Date.now()?entry.value:undefined;
  }
  function refresh(){
    // A manual refresh always rechecks every digest against the database.
    const validated=parts;
    clear();
    if(date===localDay())parts=validated;
  }
  async function load(tab:string){
    if(shared(tab))return get('live');
    if(tab==='overview')return get('overview');
    if(tab==='issue'||tab==='collection'||tab==='inventory'){
      const [desk,balances]=await Promise.all([get('desk'),get('balances')]);
      return {...desk,loans:balances.loans,issuesByPatient:balances.issuesByPatient,collectionsByPatient:balances.collectionsByPatient};
    }
    if(tab==='warehouse'||tab==='settings')return get('desk');
    return get(tab);
  }
  return {get,load,clear,invalidate,peek,refresh};
}
export type ViewSource=ReturnType<typeof createViewSource>;
