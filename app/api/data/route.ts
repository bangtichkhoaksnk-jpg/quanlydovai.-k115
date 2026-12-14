import { historyPage } from '@/lib/history-page';
import { readLive, readDelta, deltaEnabled } from '@/lib/loan-summary';
import { validHash, validPart } from '@/lib/linen-snapshot';
import { batches } from '@/lib/dashboard-stream';
import { screens } from '@/lib/dashboard-data';
import { loadPages } from '@/lib/dashboard-query';
import { db } from '@/lib/supabase';
import { requireSession } from '@/lib/auth';
import { fail, ok } from '@/lib/http';

export const dynamic = 'force-dynamic';

// POST keeps revision hashes out of shared URLs and access logs. This endpoint
// performs a read only. The server never accepts patient fields from the client.
export async function POST(request: Request){
  try{
    const start=Date.now();
    if(!deltaEnabled())throw new Error('Cần tải lại phiên bản hiện tại.');
    const {id,role,fullName}=await requireSession();
    const authMs=Date.now()-start;
    const {day,seen}=await request.json();
    if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!seen||typeof seen!=='object'||
        Array.isArray(seen)||Object.keys(seen).length>66||
        Object.entries(seen).some(([k,v])=>!validPart(k)||!validHash(v)))
      throw new Error('Thông tin đồng bộ không hợp lệ.');
    const result=await readDelta({id,role,fullName},day,seen,
      AbortSignal.any([request.signal,AbortSignal.timeout(30000)]));
    const bytes=new TextEncoder().encode(JSON.stringify({...result,complete:true}));
    console.info('dashboard_request',{screen:'delta',authMs,readMs:Date.now()-start-authMs,bytes:bytes.length});
    return new Response(new ReadableStream({
      start(controller){
        for(let i=0;i<bytes.length;i+=65536)controller.enqueue(bytes.subarray(i,i+65536));
        controller.close();
      }
    }),{headers:{'Cache-Control':'private, no-store','Content-Type':'application/json; charset=utf-8'}});
  }catch(error){return fail(error)}
}

export async function GET(request: Request) {
  try {
    const started=Date.now();
    const params = new URL(request.url).searchParams;
    const screen=params.get('screen')||'';
    const session = await requireSession(screen==='reports'||screen==='transactions'||screen==='settings'||screen==='classicAdmin');
    const authTime=Date.now()-started;
    const s = db();
    const from=params.get('from')||'',to=params.get('to')||'';
    if([from,to].some(d=>d&&!/^\d{4}-\d{2}-\d{2}$/.test(d)) || (from&&to&&from>to))throw new Error('Khoảng ngày không hợp lệ.');
    if(params.get('v')==='4' && (screen==='stocktakes'||screen==='transactions')){
      const {id,role}=session;
      const page=Number(params.get('page'));
      const data=await historyPage(screen,page,from,to,request.signal);
      return Response.json({session:{id,role},page,...data},{headers:{'Cache-Control':'private, no-store'}});
    }
    if(params.get('v')==='4'){
      const day=params.get('day')||'';
      if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!['live','changes'].includes(screen)||process.env.LINEN_LIVE_V1!=='on')
        throw new Error('Cần tải lại phiên bản hiện tại.');
      const {id,role,fullName}=session;
      const signal=AbortSignal.any([request.signal,AbortSignal.timeout(30000)]);
      const snapshot=await readLive({id,role,fullName},day,screen==='live',signal);
      console.info('dashboard_request',{screen,authMs:authTime,readMs:Date.now()-started-authTime});
      // Stream so a large active census is not cut at a buffered response limit.
      const stream=new ReadableStream({
        start(controller){
          const bytes=new TextEncoder().encode(JSON.stringify({...snapshot,complete:true}));
          for(let i=0;i<bytes.length;i+=65536)controller.enqueue(bytes.subarray(i,i+65536));
          controller.close();
        }
      });
      return new Response(stream,{headers:{'Cache-Control':'private, no-store','Content-Type':'application/json; charset=utf-8'}});
    }
    if(params.get('v')==='3'&&screen==='reports'&&params.get('summary')==='1'&&params.get('reportVersion')==='2'&&deltaEnabled()){
      // The existing requireSession guard has verified ADMIN. A fractional
      // quantity uses the original per-line JS summation for the same rounding.
      const [result,ledger]=await Promise.all([
        s.rpc('linen_report_summary_v2',{p_from:from||null,p_to:to||null}).abortSignal(request.signal),
        historyPage('transactions',0,from,to,request.signal)
      ]);
      const report=result.data;
      if(!result.error&&report?.version===2&&Array.isArray(report.settings)&&report.integral===true&&Number.isSafeInteger(report.slips)&&
         Array.isArray(report.regular)&&Array.isArray(report.urgent)&&
         report.regular.every((r:any)=>Number.isSafeInteger(r.quantity))&&
         report.urgent.every((r:any)=>Number.isSafeInteger(r.out_qty))){
        const {id,role,fullName}=session;
        console.info('dashboard_request',{screen:'reports',authMs:authTime,readMs:Date.now()-started-authTime});
        return Response.json({session:{id,role,fullName},report,ledger,complete:true},
          {headers:{'Cache-Control':'private, no-store'}});
      }
      request.signal.throwIfAborted();
    }
    if(params.get('v')==='3'){
      const day=params.get('day')||'';
      if(!Object.hasOwn(screens,screen)||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new Error('Mục hoặc ngày không hợp lệ.');
      const abort=new AbortController();
      const signal=AbortSignal.any([request.signal,abort.signal]);
      const encoder=new TextEncoder();
      const {id,fullName,role}=session;
      // A single authenticated request streams verified pages. The browser
      // only commits the result after receiving the final completion flag.
      const stream=new ReadableStream({
        async start(controller){
          const send=(value:string)=>controller.enqueue(encoder.encode(value));
          try{
            send('{"session":'+JSON.stringify({id,fullName,role})+',"batches":[');
            const summary=screen==='reports'&&params.get('summary')==='1';
            const ledger=summary?historyPage('transactions',0,from,to,signal).catch(()=>null):null;
            let first=true;
            for await(const pages of batches(screen,day,p=>loadPages(p,signal,{from,to,summary}))){
              signal.throwIfAborted();
              send((first?'':',')+JSON.stringify(pages));
              first=false;
            }
            if(ledger){
              const firstPage=await ledger;
              if(!firstPage)throw new Error('ledger');
              send('],"ledger":'+JSON.stringify(firstPage)+',"complete":true}');
            }else send('],"complete":true}');
            const elapsed=Date.now()-started;
            if(elapsed>2000)console.info('slow_dashboard_read',{screen,authMs:authTime,readMs:elapsed-authTime});
          }catch(e){
            if(signal.aborted)return;
            const changed=e instanceof Error && e.message==='changed';
            console.warn('dashboard_read_failed',screen,changed?'changed':'query');
            send('],"complete":false,"changed":'+changed+'}');
          }finally{
            if(!abort.signal.aborted)controller.close();
          }
        },
        cancel(){abort.abort()}
      });
      return new Response(stream,{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'}});
    }
    if (params.get('v') !== '2') throw new Error('Phiên bản này đã cũ. Mở https://quanlydovaidk115.vercel.app/mo để vào bản hiện hành.');
    const inventory=params.get('inventory');
    if (inventory) {
      const result=await s.from('audit_logs').select('detail').eq('action','KIEM_KE_CHI_TIET')
        .eq('entity_id',inventory).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) throw new Error('Không có bản lưu chi tiết bệnh nhân của phiếu này.');
      const rows=JSON.parse(result.data.detail);
      if (!Array.isArray(rows)) throw new Error('Bản lưu chi tiết không hợp lệ.');
      const response=ok(rows);
      response.headers.set('Cache-Control','private, no-store');
      return response;
    }
    const response = ok({session,pages:await loadPages(params,request.signal)});
    response.headers.set('Cache-Control','private, no-store');
    return response;
  } catch (error) { return fail(error); }
}
