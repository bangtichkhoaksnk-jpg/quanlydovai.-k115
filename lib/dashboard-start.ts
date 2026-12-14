import { compactLoans, readDashboard } from './dashboard-data';
import { loadPages } from './dashboard-query';
import { batches } from './dashboard-stream';

type Session={id:string;fullName:string;role:string};
type Row=Record<string,any>;
type Part='overview'|'desk'|'balances';

// These tables have exactly the same projection, ordering and filter on
// both views. Scope the reusable promises to ONE verified request only.
export function dashboardReader(session:Session,day:string,signal:AbortSignal){
  const shared=new Map<string,Promise<Row>>();
  async function load(params:URLSearchParams){
    const result:Row={};
    const waits:Promise<void>[]=[];
    const rest=new URLSearchParams(params);
    for(const key of ['settings','items','departments']){
      const offset=params.get(key);
      if(offset===null)continue;
      rest.delete(key);
      const id=key+'/'+offset;
      if(!shared.has(id)){
        const one=new URLSearchParams({screen:params.get('screen')!,day,[key]:offset});
        shared.set(id,loadPages(one,signal).then(p=>p[key]));
      }
      waits.push(shared.get(id)!.then(page=>{result[key]=page}));
    }
    if(rest.size>3)waits.push(loadPages(rest,signal).then(p=>{Object.assign(result,p)}));
    await Promise.all(waits);
    return result;
  }
  async function read(part:Part){
    const start=Date.now();
    try{
      const iterator=batches(part,day,load);
      const data=await readDashboard(async()=>{
        const next=await iterator.next();
        if(next.done)throw new Error('incomplete');
        return {session,pages:next.value};
      },part,day);
      if(!(await iterator.next()).done)throw new Error('incomplete');
      if(part==='balances')return {day,session,loans:compactLoans(data)};
      if(part==='desk')return {session,day,settings:data.settings,patients:data.patients,items:data.items,
        stock:data.stock,staff:data.staff,departments:data.departments,packages:data.packages,packageItems:data.packageItems};
      const {settings,patients,departments,todayIssued,todayReturned,losses}=data;
      return {session,day,settings,patients,departments,todayIssued,todayReturned,losses};
    }finally{
      console.info('dashboard_timing',{screen:part,readMs:Date.now()-start});
    }
  }
  return read;
}
