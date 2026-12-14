'use client';
import { useEffect, useState } from 'react';

type Row=Record<string,any>;
type Slice={rows:Row[];total:number};

// Keep at most one additional page and discard any late response when the
// period, user or source data changes. Seed the ledger with the summary read.
export function useHistoryPage(kind:'stocktakes'|'transactions',source:Row|undefined,from='',to='',editing=false){
 const [target,setTarget]=useState({source,page:0});
 const [result,setResult]=useState<{source:Row,page:number,data?:Slice,error?:string}>();
 const [retry,setRetry]=useState(0);
 const page=kind==='stocktakes'||target.source===source?target.page:0;
 const seeded=page===0&&source?.ledger;
 useEffect(()=>{
   if(!source||seeded)return;
   const controller=new AbortController();
   let active=true;
   const timeout=setTimeout(()=>controller.abort(),30000);
   const params=new URLSearchParams({v:'4',screen:kind,page:String(page),from,to});
   async function load(){
     const response=await fetch('/api/data?'+params,{cache:'no-store',credentials:'same-origin',signal:controller.signal});
     if(!response.ok)throw new Error('Chưa tải được trang. Vui lòng thử lại.');
     const data=await response.json();
     if(data.session?.id!==source!.session.id||data.session?.role!==source!.session.role)throw new Error('Phiên làm việc đã thay đổi.');
     if(data.page!==page||!Number.isSafeInteger(data.total)||!Array.isArray(data.rows)||
       data.rows.length!==Math.min(100,Math.max(0,data.total-page*100)))throw new Error('Chưa nhận đủ dữ liệu.');
     if(!active)return;
     if(page>0&&page*100>=data.total){setTarget({source,page:0});return}
     setResult({source:source!,page,data});
   }
   setResult(undefined);
   load().catch(error=>{if(active)setResult({source,page,error:error.name==='AbortError'?'Quá thời gian tải.':error.message})})
     .finally(()=>clearTimeout(timeout));
   return ()=>{active=false;clearTimeout(timeout);controller.abort()};
 },[kind,page,source,from,to,seeded,retry]);
 const value=result?.page===page&&result.source===source?result:undefined;
 const data:Slice|undefined=seeded||value?.data;
 const last=Math.max(0,Math.ceil((data?.total??0)/100)-1);
 const button=(label:string,to:number)=><button type="button" className="btn secondary" disabled={editing||to===page||to<0||to>last}
   onClick={()=>setTarget({source,page:to})}>{label}</button>;
 const controls=value?.error?<div className="alert error" role="alert">{value.error} <button type="button" className="btn" onClick={()=>setRetry(n=>n+1)}>Thử lại</button></div>:
   !data?<p role="status">Đang tải trang…</p>:<div className="actions">
   {kind==='transactions'&&<span>{data.total} giao dịch</span>}
   {last>0&&<>{button('Đầu',0)}{button('Trước',page-1)}
    <span>Trang {page+1}/{last+1}{kind==='stocktakes'?' · '+data.total+' dòng':''}</span>
    {button('Sau',page+1)}{button('Cuối',last)}</>}
  </div>;
 return {rows:data?.rows,controls};
}
