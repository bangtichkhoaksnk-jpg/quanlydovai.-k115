import { fetchScreen } from './dashboard-data';

type Row=Record<string,any>;
type Entry={expires:number,request:Promise<Row>,controller:AbortController};
type Session={id:string;role:string};
export const localDay=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date());
export const periodFor=(tab:string,day:string)=>tab==='reports'?{from:day.slice(0,7)+'-01',to:day}:
  tab==='tracking'?{from:day,to:day}:undefined;

// One instance per mounted session. Only one period per view is kept in RAM.
// Do not persist hospital records in browser storage or share between users.
export function createViewSource(user:Session,initial?:Row|null,read=fetchScreen,initialLoans?:Promise<Row|null>){
  const entries=new Map<string,Entry>();
  let date=localDay();
  const initialUntil=Date.now()+20000;
  if(initial?.day===date&&initial?.session?.id===user.id&&initial?.session?.role===user.role){
    entries.set('overview',{expires:initialUntil,request:Promise.resolve(initial),controller:new AbortController()});
  }
  function clear(keys?:string[]){
    if(!keys||keys.includes('balances'))initialLoans=undefined;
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
      if(key==='balances' && initialLoans && Date.now()<initialUntil){
        const pending=initialLoans;
        initialLoans=undefined;
        // A streamed server prop can be a thenable. Fall back to the authenticated
        // endpoint if that part of the response is interrupted.
        let deadline:ReturnType<typeof setTimeout>|undefined;
        const result=await Promise.race([
          Promise.resolve(pending).catch(()=>null),
          new Promise<null>(resolve=>{deadline=setTimeout(()=>resolve(null),4000)})
        ]).finally(()=>clearTimeout(deadline));
        controller.signal.throwIfAborted();
        if(result?.day===day)return {session:result.session,loans:new Map(result.loans)};
      }
      return read(key,day,controller.signal,periodFor(key,day));
    };
    entry.request=run().catch((err:Error)=>{
      if(!controller.signal.aborted && (err.message?.startsWith('Dữ liệu thay đổi')||
          err.message?.startsWith('Kết nối bị ngắt')||err instanceof TypeError))return run();
      throw err;
    }).then(result=>{
      controller.signal.throwIfAborted();
      if(result.session.id!==user.id || result.session.role!==user.role){
        clear();
        throw new Error('Phiên đăng nhập đã hết hạn.');
      }
      entry.expires=Date.now()+20000;
      return {...result,period:periodFor(key,day)};
    }).catch(err=>{
      if(entries.get(key)===entry)entries.delete(key);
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
    clear(affected[action]);
  }
  async function load(tab:string){
    if(tab==='overview')return get('overview');
    if(tab==='issue'||tab==='collection'||tab==='inventory'){
      const [desk,balances]=await Promise.all([get('desk'),get('balances')]);
      return {...desk,loans:balances.loans,issuesByPatient:balances.issuesByPatient,collectionsByPatient:balances.collectionsByPatient};
    }
    if(tab==='warehouse'||tab==='settings')return get('desk');
    return get(tab);
  }
  return {get,load,clear,invalidate};
}
export type ViewSource=ReturnType<typeof createViewSource>;
