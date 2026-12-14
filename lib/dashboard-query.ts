import { db } from '@/lib/supabase';

// Server only. Call after session validation; never send the service credential to the browser.
export async function loadPages(params:URLSearchParams,signal?:AbortSignal,period?:{from:string,to:string,summary?:boolean}){
    const s=db();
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
    if(screen==='desk'){
      tables.patients=()=>recent('patients','id,medical_code,full_name,gender,department_id,departments(name),status,admission_date,note,updated_at').eq('status','ACTIVE');
    }
    if(screen && ['overview','balances','issue','collection','inventory'].includes(screen)){
      tables.issues=()=>recent('issue_slips','id,patient_id,issue_date,created_at,patients!inner(status)').eq('patients.status','ACTIVE');
      tables.collections=()=>recent('collections','id,patient_id,discharged,collection_date,created_at,patients!inner(status)').eq('patients.status','ACTIVE');
      tables.issueLines=()=>select('issue_items','id,item_id,quantity,slip_id,issue_slips!inner(patients!inner(status))')
        .eq('issue_slips.patients.status','ACTIVE').order('id');
      tables.collectionLines=()=>select('collection_items','id,item_id,returned_qty,collection_id,collections!inner(patients!inner(status))')
        .eq('collections.patients.status','ACTIVE').order('id');
    }
    if(screen==='classic'||screen==='classicAdmin'){
      tables.collections=()=>recent('collections','id,patient_id,collection_date,created_at,discharged');
      tables.collectionLines=()=>select('collection_items','id,item_id,returned_qty,collection_id').order('id');
    }
    if(screen==='reports'||screen==='classic'||screen==='classicAdmin'){
      tables.issues=()=>recent('issue_slips','id,patient_id,issue_date,created_at');
      tables.issueLines=()=>select('issue_items','id,item_id,quantity,slip_id').order('id');
      tables.transactions=()=>recent('warehouse_transactions','id,created_at,transaction_date,transaction_type,item_id,in_qty,out_qty,balance_after,performed_by,catalog_items(name,code,unit,item_type)');
    }
    if(period && (period.from || period.to)){
      const {from,to}=period;
      const dates=(query:any,column:string)=>{
        if(from)query=query.gte(column,from);
        if(to)query=query.lte(column,to);
        return query;
      };
      if(screen==='reports'){
        tables.issues=()=>dates(recent('issue_slips','id,issue_date,created_at'),'issue_date');
        tables.issueLines=()=>dates(select('issue_items','id,item_id,quantity,slip_id,issue_slips!inner(issue_date)').order('id'),'issue_slips.issue_date');
        tables.transactions=()=>dates(recent('warehouse_transactions','id,created_at,transaction_date,transaction_type,item_id,in_qty,out_qty,balance_after,performed_by,catalog_items(name,code,unit,item_type)'),'transaction_date');
      }
      if(screen==='tracking'){
        const match=(column:string)=>from&&to?'and('+column+'.gte.'+from+','+column+'.lte.'+to+')':
          column+(from?'.gte.'+from:'.lte.'+to);
        tables.patients=()=>recent('patients','id,medical_code,full_name,department_id,departments(name),status,admission_date,discharge_date,created_at')
          .or(['status.eq.ACTIVE',match('admission_date'),match('discharge_date')].join(','));
      }
    }
    if(screen==='reports'&&period?.summary){
      // The summary uses all emergency issues in the period. The transaction
      // ledger itself is read 100 rows at a time, independently of this set.
      const transactions=tables.transactions;
      tables.transactions=()=>transactions().eq('transaction_type','EMERGENCY_ISSUE');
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
      const query=tables[key]().range(offset,offset+size-1);
      if(signal)query.abortSignal(signal);
      const {data,error,count} = await query;
      if (error) throw error;
      if (!Array.isArray(data) || !Number.isSafeInteger(count) || count<0) throw new Error('Không xác minh được số dòng.');
      // Drop filter-only joins before sending thousands of detail lines.
      if (screen && ['issueLines','collectionLines','todayIssued','todayReturned'].includes(key)) {
        for (const row of data) { delete row.issue_slips; delete row.collections; }
      }
      return [key,{rows:data,total:count}];
    }));
    return Object.fromEntries(results);
}
