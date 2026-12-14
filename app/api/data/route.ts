import { batches } from '@/lib/dashboard-stream';
import { screens } from '@/lib/dashboard-data';
import { loadPages } from '@/lib/dashboard-query';
import { db } from '@/lib/supabase';
import { requireSession } from '@/lib/auth';
import { fail, ok } from '@/lib/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const started=Date.now();
    const params = new URL(request.url).searchParams;
    const screen=params.get('screen')||'';
    const session = await requireSession(screen==='reports'||screen==='settings'||screen==='classicAdmin');
    const authTime=Date.now()-started;
    const s = db();
    if(params.get('v')==='3'){
      const day=params.get('day')||'';
      if(!Object.hasOwn(screens,screen)||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new Error('Mục hoặc ngày không hợp lệ.');
      const from=params.get('from')||'',to=params.get('to')||'';
      if([from,to].some(d=>d&&!/^\d{4}-\d{2}-\d{2}$/.test(d)) || (from&&to&&from>to))throw new Error('Khoảng ngày không hợp lệ.');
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
            let first=true;
            for await(const pages of batches(screen,day,p=>loadPages(p,signal,{from,to}))){
              signal.throwIfAborted();
              send((first?'':',')+JSON.stringify(pages));
              first=false;
            }
            send('],"complete":true}');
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
