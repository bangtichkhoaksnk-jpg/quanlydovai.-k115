import { db } from '@/lib/supabase';

import { parseLive } from './linen-snapshot';
export { parseLive } from './linen-snapshot';
type Row = Record<string, any>;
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

export const deltaEnabled=()=>process.env.LINEN_LIVE_V1==='on'&&process.env.LINEN_DELTA_V2==='on';

export async function readDelta(session:Session,day:string,seen:Record<string,string>,signal:AbortSignal){
  const start=Date.now();
  const {data,error}=await db().rpc('dashboard_linen_delta_v2',{p_day:day,p_seen:seen}).abortSignal(signal);
  signal.throwIfAborted();
  if(error||data?.day!==day||data?.version!==2||!data.parts)
    throw new Error('Chưa nhận đủ dữ liệu. Vui lòng đồng bộ lại.');
  const changed=Object.keys(data.parts).filter(k=>data.parts[k][1]!==null).length;
  console.info('dashboard_delta',{readMs:Date.now()-start,changed,sections:Object.keys(data.parts).length});
  return {session,day,wire:data};
}
