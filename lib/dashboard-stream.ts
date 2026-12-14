import { screens } from './dashboard-data';
type Pages=Record<string,{rows:any[],total:number}>;
type Load=(params:URLSearchParams)=>Promise<Pages>;

// Preload up to three consecutive ranges at a time. Preserve the server's
// effective page size, which can be smaller than the requested range.
export async function* batches(screen:string,day:string,load:Load){
  const keys=['settings',...screens[screen]];
  const base=()=>new URLSearchParams({v:'2',screen,day});
  const first=base();
  for(const key of keys) first.set(key,'0');
  const initial=await load(first);
  yield initial;
  const offsets=new Map<string,number>();
  for(const key of keys){
    const page=initial[key];
    if(!page || page.rows.length>page.total || (page.total && !page.rows.length))throw new Error('changed');
    offsets.set(key,page.rows.length);
  }
  while(true){
    const work:URLSearchParams[]=[];
    for(let i=0;i<3;i++){
      const params=base();
      for(const key of keys){
        const start=offsets.get(key)!;
        if(start>=initial[key].total)continue;
        params.set(key,String(start));
        offsets.set(key,start+initial[key].rows.length);
      }
      if(!keys.some(k=>params.has(k)))break;
      work.push(params);
    }
    if(!work.length)return;
    const pages=await Promise.all(work.map(load));
    for(const [i,page] of pages.entries()){
      for(const key of keys){
        const start=work[i].get(key);
        if(start===null)continue;
        const expected=Math.min(initial[key].rows.length,initial[key].total-Number(start));
        if(page[key]?.total!==initial[key].total || page[key].rows.length!==expected)throw new Error('changed');
      }
      yield page;
    }
  }
}
