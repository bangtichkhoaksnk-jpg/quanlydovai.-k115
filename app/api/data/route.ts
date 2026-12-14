import { loadPages } from '@/lib/dashboard-query';
import { db } from '@/lib/supabase';
import { requireSession } from '@/lib/auth';
import { fail, ok } from '@/lib/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const session = await requireSession();
    const s = db();
    const params = new URL(request.url).searchParams;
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
