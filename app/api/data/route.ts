import { db } from '@/lib/supabase';
import { requireSession } from '@/lib/auth';
import { fail, ok } from '@/lib/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const session = await requireSession();
    const s = db();
    const params = new URL(request.url).searchParams;
    if (params.get('v') !== '2') throw new Error('Hãy tải lại trang để dùng phiên bản đồng bộ mới.');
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
    // Only allow fixed projections. Every sort ends in a unique key.
    const tables: Record<string, () => any> = {
      settings: () => select('settings').order('key'),
      departments: () => select('departments').order('sort_order').order('id'),
      staff: () => select('staff').order('full_name').order('id'),
      items: () => select('catalog_items').order('sort_order').order('id'),
      packages: () => select('issue_packages').order('sort_order').order('id'),
      packageItems: () => select('issue_package_items').order('package_id').order('item_id'),
      patients: () => recent('patients','*,departments(name)'),
      stock: () => select('warehouse_stock','*,catalog_items(*)').order('updated_at',desc).order('item_id'),
      transactions: () => recent('warehouse_transactions','*,catalog_items(name,code,unit,item_type),patients(medical_code,full_name)'),
      losses: () => recent('losses','*,patients(medical_code,full_name),catalog_items(name,code,unit)','loss_date'),
      issues: () => recent('issue_slips','*,patients(medical_code,full_name,departments(name))'),
      issueLines: () => select('issue_items').order('id'),
      collections: () => recent('collections'),
      collectionLines: () => select('collection_items').order('id'),
      inventories: () => recent('inventories','*,departments(name)','inventory_time'),
      inventoryLines: () => select('inventory_items').order('id'),
    };
    const screen=params.get('screen');
    const day=params.get('day')||'';
    if(screen && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Ngày không hợp lệ.');
    if(screen==='overview'){
      tables.patients=()=>recent('patients','id,status,department_id,admission_date,discharge_date,created_at')
        .or('status.eq.ACTIVE,admission_date.eq.'+day+',discharge_date.eq.'+day);
      tables.todayIssued=()=>select('issue_items','id,item_id,quantity,issue_slips!inner(issue_date)').eq('issue_slips.issue_date',day).order('id');
      tables.todayReturned=()=>select('collection_items','id,returned_qty,collections!inner(collection_date)').eq('collections.collection_date',day).order('id');
      tables.losses=()=>select('losses','id,loss_date,quantity').eq('loss_date',day).order('id');
    }else if(screen && ['warehouse','issue','collection','inventory'].includes(screen)){
      tables.patients=()=>recent('patients','*,departments(name)').eq('status','ACTIVE');
    }
    if(screen && ['overview','issue','collection','inventory'].includes(screen)){
      tables.issues=()=>recent('issue_slips','id,patient_id,issue_date,created_at,patients!inner(status)').eq('patients.status','ACTIVE');
      tables.collections=()=>recent('collections','id,patient_id,discharged,collection_date,created_at,patients!inner(status)').eq('patients.status','ACTIVE');
      tables.issueLines=()=>select('issue_items','id,item_id,quantity,slip_id,issue_slips!inner(patients!inner(status))')
        .eq('issue_slips.patients.status','ACTIVE').order('id');
      tables.collectionLines=()=>select('collection_items','id,item_id,returned_qty,collection_id,collections!inner(patients!inner(status))')
        .eq('collections.patients.status','ACTIVE').order('id');
    }
    const desc = {ascending:false};
    function select(table:string, fields='*') {
      return s.from(table).select(fields,{count:'exact'});
    }
    function recent(table:string, fields='*', sort='created_at') {
      return select(table,fields).order(sort,desc).order('id',desc);
    }
    const entries = [...params.entries()].filter(([key])=>!['v','screen','day'].includes(key));
    const pages = entries.length ? entries : Object.keys(tables).map(key=>[key,'0']);
    if (pages.length > Object.keys(tables).length) throw new Error('Yêu cầu không hợp lệ.');
    const results = await Promise.all(pages.map(async ([key,value])=>{
      const offset = Number(value);
      if (!Object.hasOwn(tables,key) || !Number.isSafeInteger(offset) || offset<0) throw new Error('Trang không hợp lệ.');
      const size = screen ? 750 : 250;
      const {data,error,count} = await tables[key]().range(offset,offset+size-1);
      if (error) throw error;
      if (!Array.isArray(data) || !Number.isSafeInteger(count) || count<0) throw new Error('Không xác minh được số dòng.');
      return [key,{rows:data,total:count}];
    }));
    const response = ok({session,pages:Object.fromEntries(results)});
    response.headers.set('Cache-Control','private, no-store');
    return response;
  } catch (error) { return fail(error); }
}
