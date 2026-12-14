import { db } from '@/lib/supabase';
import { verifyChildren } from './loan-summary';

type Row=Record<string,any>;

// A page limits what is displayed, never how many records can be stored.
// Respect a smaller database range limit. Changes in row count or duplicate
// IDs during a multi-request read must never yield a partial total.
async function range(read:()=>any,start:number,limit:number,signal:AbortSignal){
  const rows:Row[]=[];
  let total:number|undefined;
  do{
    signal.throwIfAborted();
    const offset=start+rows.length;
    const end=Math.min(start+limit-1,offset+749);
    const result=await read().range(offset,end).abortSignal(signal);
    const {data,count,error}=result;
    if(error)throw error;
    if(!Array.isArray(data)||!Number.isSafeInteger(count)||count<0||data.length>end-offset+1||
        (total!=null&&total!==count)||(!data.length&&offset<count))throw new Error('changed');
    total=count;
    rows.push(...data);
  }while(rows.length<limit&&start+rows.length<total!);
  if(rows.length!==Math.max(0,Math.min(limit,total!-start))||new Set(rows.map(x=>x.id)).size!==rows.length)
    throw new Error('changed');
  return {rows,total:total!};
}

export async function historyPage(kind:'transactions'|'stocktakes',page:number,from:string,to:string,signal:AbortSignal){
  if(!Number.isSafeInteger(page)||page<0||!Number.isSafeInteger(page*100+99))throw new Error('Trang không hợp lệ.');
  const s=db();
  const desc={ascending:false};
  if(kind==='transactions'){
    const read=()=>{
      let q=s.from('warehouse_transactions').select('id,transaction_date,transaction_type,in_qty,out_qty,balance_after,performed_by,catalog_items(name)',{count:'exact'});
      if(from)q=q.gte('transaction_date',from);
      if(to)q=q.lte('transaction_date',to);
      return q.order('created_at',desc).order('id',desc);
    };
    return range(read,page*100,100,signal);
  }
  const headers='id,inventory_time,scope,performed_by,patient_count,departments(name)';
  const read=(fields:string)=>s.from('inventories').select(fields,{count:'exact'}).order('inventory_time',desc).order('id',desc);
  const details='id,inventory_id,item_id,expected_qty,actual_qty';
  try{
    const result=await range(()=>read(headers+',inventory_items('+details+'),detail_count:inventory_items(count)'),page*100,100,signal);
    verifyChildren(result.rows,'inventory_items');
    return result;
  }catch{
    signal.throwIfAborted();
    const result=await range(()=>read(headers),page*100,100,signal);
    for(let i=0;i<result.rows.length;i+=40){
      const ids=result.rows.slice(i,i+40).map(r=>r.id);
      const items=await range(()=>s.from('inventory_items').select(details,{count:'exact'})
        .in('inventory_id',ids).order('id'),0,Number.MAX_SAFE_INTEGER,signal);
      const groups=new Map<string,Row[]>(ids.map(id=>[id,[]]));
      for(const line of items.rows){
        const group=groups.get(line.inventory_id);
        if(!group)throw new Error('changed');
        group.push(line);
      }
      for(const row of result.rows.slice(i,i+40))row.inventory_items=groups.get(row.id);
    }
    return result;
  }
}
