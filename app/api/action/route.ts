import { after } from 'next/server';
import { db } from '@/lib/supabase';
import { createClient as createUserClient } from '@/lib/supabase/server';
import { requireSession } from '@/lib/auth';
import { fail, ok } from '@/lib/http';

type Line = { itemId: string; quantity: number; returnedQty?: number };

// Compare-and-swap prevents concurrent additions from overwriting each other.
async function incrementIssued(s:any,current:any,delta:number) {
  let quantity=Number(current.quantity);
  for(let attempt=0;attempt<5;attempt++){
    const result=await s.from('issue_items').update({quantity:quantity+delta})
      .eq('id',current.id).eq('quantity',quantity).select('id').maybeSingle();
    if(result.error || result.data) return result;
    const fresh=await s.from('issue_items').select('quantity').eq('id',current.id).single();
    if(fresh.error) return fresh;
    quantity=Number(fresh.data.quantity);
  }
  throw new Error('Kho đã trừ nhưng phiếu vừa thay đổi. Cần đối chiếu trước khi cấp tiếp.');
}

async function audit(user: string, action: string, entity: string, entityId = '', detail = '') {
  const {error}=await db().from('audit_logs').insert({ user_name: user, action, entity, entity_id: entityId, detail });
  if (error) throw new Error('Dữ liệu chính đã lưu nhưng chưa ghi được nhật ký. Hãy đối chiếu trước khi nhập lại.');
}

function auditLater(user: string, action: string, entity: string, entityId = '', detail = '') {
  after(() => audit(user, action, entity, entityId, detail)
    .catch(error => console.error(`Không thể ghi nhật ký ${action}:`, error)));
}

function cleanStockLines(lines: unknown): Line[] {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('Phiếu kho chưa có mặt hàng.');
  }

  const merged = new Map<string, number>();
  for (const row of lines) {
    const itemId = typeof row?.itemId === 'string' ? row.itemId.trim() : '';
    const quantity = Number(row?.quantity);
    if (!itemId) throw new Error('Vui lòng chọn đầy đủ mặt hàng.');
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error('Số lượng nhập kho phải lớn hơn 0.');
    }
    merged.set(itemId, (merged.get(itemId) || 0) + quantity);
  }

  return [...merged].map(([itemId, quantity]) => ({ itemId, quantity }));
}

function cleanIssueLines(lines: unknown): Line[] {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('Chưa chọn đồ cấp phát.');
  }

  const merged = new Map<string, number>();
  for (const row of lines) {
    const itemId = typeof row?.itemId === 'string' ? row.itemId.trim() : '';
    const quantity = Number(row?.quantity);
    if (!itemId) throw new Error('Vui lòng chọn đầy đủ mặt hàng.');
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error('Số lượng cấp phát phải lớn hơn 0.');
    }
    merged.set(itemId, (merged.get(itemId) || 0) + quantity);
  }

  return [...merged].map(([itemId, quantity]) => ({ itemId, quantity }));
}

async function describeStockShortage(s: any, lines: Line[]): Promise<string | null> {
  const itemIds = lines.map(line => line.itemId);
  const [stockResult, itemResult] = await Promise.all([
    s.from('warehouse_stock').select('item_id,quantity').in('item_id', itemIds),
    s.from('catalog_items').select('id,code,name,unit').in('id', itemIds),
  ]);
  if (stockResult.error) throw stockResult.error;
  if (itemResult.error) throw itemResult.error;

  const stockByItem = new Map<string, number>((stockResult.data || []).map((row: any) => [row.item_id, Number(row.quantity) || 0]));
  const itemById = new Map<string, any>((itemResult.data || []).map((row: any) => [row.id, row]));
  const shortage = lines.find(line => !stockByItem.has(line.itemId) || (stockByItem.get(line.itemId) || 0) < line.quantity);
  if (!shortage) return null;

  const item = itemById.get(shortage.itemId);
  const label = item?.code && item?.name
    ? `${item.code} – ${item.name}`
    : item?.name || `Mặt hàng ${shortage.itemId}`;
  const unit = item?.unit || '';
  const stock = stockByItem.get(shortage.itemId) || 0;
  return `KHÔNG ĐỦ TỒN KHO: ${label}; tồn ${stock} ${unit}, cần ${shortage.quantity} ${unit}.`.replace(/  +/g, ' ').trim();
}

async function changeStock(s: any, lines: unknown, type: 'RECEIPT'|'ADMISSION_ISSUE'|'EMERGENCY_ISSUE', meta: Record<string, any>, prechecked=false) {
  const clean = cleanStockLines(lines);
  if (type !== 'RECEIPT' && !prechecked) {
    const shortage = await describeStockShortage(s, clean);
    if (shortage) throw new Error(shortage);
  }

  const { error } = await s.rpc('apply_stock_transaction', { p_lines: clean, p_type: type, p_date: meta.date || new Date().toISOString().slice(0,10), p_patient_id: meta.patientId || null, p_department: meta.department || null, p_performed_by: meta.performedBy, p_note: meta.note || null });
  if (error) {
    // Bảo vệ trường hợp tồn thay đổi giữa lúc kiểm tra trước và lúc RPC khóa dòng.
    if (type !== 'RECEIPT' && /KHÔNG ĐỦ TỒN KHO/i.test(String(error.message || ''))) {
      const shortage = await describeStockShortage(s, clean);
      if (shortage) throw new Error(shortage);
    }
    throw error;
  }
  return clean;
}

function collectionResult(body: Record<string,any>,id:string,lossCount:number,missing:any[]){
  return {
    lossCount,
    collectionId: id,
    collectionNo: 'TG-' + String(id).slice(0,8).toUpperCase(),
    missing,
    patient: { medicalCode: body.medicalCode || '', fullName: body.fullName || '', department: body.departmentName || '' },
    collector: body.collector,
    deliverer: body.deliverer,
    date: body.date,
    reason: body.reason || 'Chưa xác định',
    resolution: body.resolution || 'Tiếp tục xác minh và xử lý theo quy định của bệnh viện.'
  };
}
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const action = body.action as string;
    const session = await requireSession(['saveSettings','saveCatalog','changePassword','saveDepartment','savePackage','savePackageItems','saveStaff'].includes(action));
    const s = db();
    const userClient = await createUserClient();

    if (action === 'receiveStock') {
      if (!body.date || !body.performedBy) throw new Error('Vui lòng chọn ngày nhập và người nhập kho.');
      // RPC kiểm tra private.is_active_user() bằng auth.uid(), nên phải nhận
      // client có cookie phiên của nhân viên; s (service role) không có auth.uid().
      const lines = await changeStock(userClient, body.items, 'RECEIPT', { date: body.date, performedBy: body.performedBy, note: body.note });
      auditLater(session.fullName, 'NHAP_KHO', 'WAREHOUSE', '', `${lines.length} mặt hàng`);
      return ok(true);
    }

    if (action === 'updatePatient') {
      if (!body.patientId || !body.medicalCode || !body.fullName || !body.departmentId || !body.admissionDate) {
        throw new Error('Thiếu thông tin bệnh nhân cần sửa.');
      }
      const updated = await s.from('patients').update({
        medical_code: String(body.medicalCode).trim(),
        full_name: String(body.fullName).trim(),
        gender: body.gender,
        department_id: body.departmentId,
        admission_date: body.admissionDate,
        note: body.patientNote || null,
        updated_at: new Date().toISOString(),
      }).eq('id', body.patientId).eq('status', 'ACTIVE').select('id').single();
      if (updated.error) throw updated.error;
      await audit(session.fullName, 'SUA_THONG_TIN_NHAP_VIEN', 'PATIENT', updated.data.id, String(body.medicalCode).trim());
      return ok(updated.data);
    }

    if (action === 'saveIssue') {
      if (!body.medicalCode || !body.fullName || !body.departmentId) throw new Error('Thiếu mã KCB, họ tên hoặc khoa điều trị.');
      if (!body.issueDate || !body.issuer || !body.admissionDate) throw new Error('Thiếu ngày vào viện, ngày cấp hoặc nhân viên cấp.');
      const lines = cleanIssueLines(body.items);
      if(process.env.LINEN_LIVE_V1==='on'){
        const slipNo='CP-'+Date.now().toString(36).toUpperCase()+'-'+crypto.randomUUID().slice(0,8).toUpperCase();
        const {data,error}=await userClient.rpc('linen_issue_v1',{p:{...body,items:lines,slipNo}});
        if(error){
          if(/KHÔNG ĐỦ TỒN KHO/i.test(error.message)){
            const shortage=await describeStockShortage(userClient,lines);
            if(shortage)throw new Error(shortage);
          }
          // Never retry a write via the legacy path after an ambiguous response.
          if(!error.code)throw new Error('Chưa xác nhận được kết quả cấp phát. Hãy đối chiếu trước khi nhập lại.');
          throw error;
        }
        if(!data?.slipNo)throw new Error('Chưa xác nhận được số phiếu. Hãy đối chiếu trước khi nhập lại.');
        return ok(data);
      }
      // Reject ordinary shortages before creating or reopening a patient.
      // The stock RPC still locks rows and verifies stock in its transaction.
      const shortage=await describeStockShortage(userClient,lines);
      if(shortage)throw new Error(shortage);
      const medicalCode = String(body.medicalCode).trim();
      const patientValues = {
        full_name: String(body.fullName).trim(),
        gender: body.gender,
        department_id: body.departmentId,
        admission_date: body.admissionDate,
        status: 'ACTIVE',
        discharge_date: null,
        note: body.patientNote || null,
        updated_at: new Date().toISOString(),
      };
      let { data: patient, error: patientError } = await s
        .from('patients')
        .select('id,status')
        .eq('medical_code', medicalCode)
        .maybeSingle();
      if (patientError) throw patientError;
      const existingPatient = Boolean(patient);
      const wasDischarged = patient?.status === 'DISCHARGED';
      if (!patient) {
        const created = await s.from('patients').insert({
          medical_code: medicalCode,
          full_name: patientValues.full_name,
          gender: patientValues.gender,
          department_id: patientValues.department_id,
          admission_date: body.admissionDate,
          status: 'ACTIVE',
          note: body.patientNote || null,
        }).select('id,status').single();
        if (created.error) throw created.error;
        patient = created.data;
      }
      if (!patient) throw new Error('Không xác định được bệnh nhân cần cấp phát.');
      if (existingPatient) {
        const updated = await s.from('patients').update(patientValues).eq('id', patient.id);
        if (updated.error) throw updated.error;
      }

      let slipData: Record<string, any> | null = null;
      let newSlip = false;
      let appended = false;
      if (existingPatient && !wasDischarged) {
        const oldSlip = await s.from('issue_slips').select('id,slip_no').eq('patient_id', patient.id).order('created_at',{ascending:false}).limit(1).maybeSingle();
        if (oldSlip.error) throw oldSlip.error;
        slipData = oldSlip.data;
        appended = Boolean(slipData);
      }

      // Cấp phát vào viện phải đi qua RPC khóa dòng tồn kho và chặn tồn âm.
      // Dùng client có cookie phiên để RPC xác thực đúng nhân viên đang thao tác.
      try {
        await changeStock(userClient, lines, 'ADMISSION_ISSUE', {
          date: body.issueDate,
          patientId: patient.id,
          department: body.departmentName || null,
          performedBy: body.issuer,
          note: body.note || body.packageName || null,
        },true);
      } catch (error) {
        // An interrupted RPC can have committed. Never erase the patient's record.
        const detail=error instanceof Error?error.message:'Chưa xác nhận được giao dịch kho.';
        throw new Error(detail+' Hồ sơ đã được giữ lại. Hãy đối chiếu giao dịch kho và phiếu cấp trước khi nhập lại.');
      }

      try {
      if (!slipData) {
        const slipNo = 'CP-' + Date.now().toString(36).toUpperCase()+'-'+crypto.randomUUID().slice(0,8).toUpperCase();
        const slip = await s.from('issue_slips').insert({
          slip_no: slipNo,
          patient_id: patient.id,
          issue_date: body.issueDate,
          issuer: body.issuer,
          receiver: body.receiver,
          package_name: body.packageName,
          note: body.note,
          image_url: body.imageUrl || null,
        }).select().single();
        if (slip.error) throw slip.error;
        slipData = slip.data;
        newSlip = true;
      }
      if (!slipData) throw new Error('Không tạo được phiếu cấp phát.');
      const issueRows = lines.map(line => ({ slip_id: slipData!.id, item_id: line.itemId, quantity: line.quantity }));
      if (newSlip) {
        const savedItems = await s.from('issue_items').insert(issueRows,{count:'exact'}).select('id');
        if (savedItems.error || savedItems.count!==issueRows.length) throw new Error('Chưa đủ dòng cấp phát.');
      } else {
        const existing=new Map<string,{id:string,quantity:number}>();
        let offset=0;
        let total:number|undefined;
        do {
          const page=await s.from('issue_items').select('id,item_id,quantity',{count:'exact'})
            .eq('slip_id',slipData.id).order('id').range(offset,offset+749);
          if(page.error)throw page.error;
          if(page.count==null || (total!==undefined && page.count!==total) ||
             (!page.data.length && offset<page.count))throw new Error('Phiếu đã thay đổi.');
          total=Number(page.count);
          for(const row of page.data)existing.set(row.item_id,row);
          offset+=page.data.length;
        }while(offset<total);
        const inserts: typeof issueRows = [];
        const updates = issueRows.flatMap(line => {
          const current = existing.get(line.item_id);
          if (!current) { inserts.push(line); return []; }
          return [incrementIssued(s,current,line.quantity)];
        });
        const updateResults = await Promise.all(updates);
        const updateError = updateResults.find(result => result.error)?.error;
        if (updateError) throw updateError;
        if (inserts.length) {
          const inserted = await s.from('issue_items').insert(inserts,{count:'exact'}).select('id');
          if (inserted.error || inserted.count!==inserts.length) throw new Error('Chưa đủ dòng cấp thêm.');
        }
      }

      auditLater(
        session.fullName,
        appended ? 'BO_SUNG_PHIEU_CU' : wasDischarged ? 'TAI_NHAP_VIEN_CAP_PHAT' : 'CAP_PHAT',
        'ISSUE',
        slipData!.id,
        slipData!.slip_no,
      );
      return ok({ slipNo: slipData.slip_no, appended, reAdmitted: wasDischarged, itemCount: lines.length });
      } catch {
        throw new Error('Kho đã trừ nhưng chưa xác nhận đủ chi tiết cấp phát. Không nhập lại. Hãy đối chiếu giao dịch kho với phiếu '+(slipData?.slip_no||'mới')+'.');
      }
    }
    if (action === 'emergencyIssue') {
      if (!body.date || !body.patientId || !body.performedBy) throw new Error('Vui lòng chọn ngày cấp, bệnh nhân và nhân viên cấp.');
      const { data: patient } = await s.from('patients').select('*,departments(name)').eq('id', body.patientId).eq('status', 'ACTIVE').single();
      if (!patient) throw new Error('Không tìm thấy bệnh nhân đang điều trị.');
      await changeStock(userClient, body.items, 'EMERGENCY_ISSUE', { date: body.date, patientId: patient.id, department: patient.departments?.name, performedBy: body.performedBy, note: body.note });
      auditLater(session.fullName, 'CAP_DOT_XUAT', 'WAREHOUSE', patient.id, 'Không thay đổi phiếu mượn bệnh nhân');
      return ok(true);
    }

    if (action === 'collectDischarge') {
      if (!body.patientId || !body.date || !String(body.collector || '').trim()) {
        throw new Error('Vui lòng chọn bệnh nhân, ngày thu gom và nhân viên thu gom.');
      }
      if (!Array.isArray(body.items)) throw new Error('Danh sách đồ thu gom không hợp lệ.');
      const details = body.items.map((x: any) => ({
        collection_id: '',
        item_id: x.itemId,
        borrowed_qty: Number(x.borrowedQty),
        returned_qty: Number(x.returnedQty),
        missing_qty: Math.max(0, Number(x.borrowedQty) - Number(x.returnedQty)),
      }));
      if (details.some((x: any) => !x.item_id || !Number.isFinite(x.borrowed_qty) || x.borrowed_qty < 0 || !Number.isFinite(x.returned_qty) || x.returned_qty < 0 || x.returned_qty > x.borrowed_qty)) {
        throw new Error('Số lượng thu gom không hợp lệ: số trả không được lớn hơn số đang mượn.');
      }
      if(process.env.LINEN_LIVE_V1==='on'){
        const items=details.map((x:any)=>({itemId:x.item_id,borrowedQty:x.borrowed_qty,returnedQty:x.returned_qty}));
        const {data,error}=await userClient.rpc('linen_collect_v1',{p:{...body,items}});
        if(error?.code)throw error;
        if(error||!data?.collectionId||!Array.isArray(data.missing)||data.missing.length!==data.lossCount)
          throw new Error('Chưa xác nhận được kết quả thu gom. Hãy đối chiếu phiếu trước khi nhập lại.');
        return ok(collectionResult(body,data.collectionId,data.lossCount,data.missing));
      }
      const { data: patient } = await s.from('patients').select('*').eq('id', body.patientId).eq('status', 'ACTIVE').single();
      if (!patient) throw new Error('Không tìm thấy bệnh nhân đang điều trị.');
      const collection = await s.from('collections').insert({
        patient_id: patient.id,
        collection_date: body.date,
        collector: String(body.collector).trim(),
        deliverer: body.deliverer,
        discharged: false,
        note: body.note,
        image_url: body.imageUrl || null,
      }).select().single();
      if (collection.error) throw collection.error;
      const collectionDetails = details.map((x: any) => ({ ...x, collection_id: collection.data.id }));
      const missing = collectionDetails.filter((x: any) => x.missing_qty > 0).map((x: any) => ({
        patient_id: patient.id,
        collection_id: collection.data.id,
        item_id: x.item_id,
        loss_date: body.date,
        quantity: x.missing_qty,
        reason: body.reason,
        resolution: body.resolution,
        recorder: session.fullName,
      }));
      const partial = new Error('Phiếu thu gom '+collection.data.id+' chưa hoàn tất. Kiểm tra chi tiết và trạng thái ra viện trước khi nhập lại.');
      if (collectionDetails.length) {
        const result = await s.from('collection_items').insert(collectionDetails,{count:'exact'}).select('id');
        if (result.error || result.count!==collectionDetails.length) throw partial;
      }
      if (missing.length) {
        const result = await s.from('losses').insert(missing,{count:'exact'}).select('id');
        if (result.error || result.count!==missing.length) throw partial;
      }
      if (body.discharged) {
        const result = await s.from('patients').update({status:'DISCHARGED',discharge_date:body.date,updated_at:new Date().toISOString()})
          .eq('id',patient.id).eq('status','ACTIVE').select('id').single();
        if (result.error) throw partial;
        const confirmed = await s.from('collections').update({discharged:true}).eq('id',collection.data.id).select('id').single();
        if (confirmed.error) throw partial;
      }
      auditLater(session.fullName, 'THU_GOM_RA_VIEN', 'PATIENT', patient.id, 'Thiếu ' + missing.length + ' loại');
      return ok(collectionResult(body,collection.data.id,missing.length,
        collectionDetails.filter((x: any) => x.missing_qty > 0)));
    }

    if (action === 'saveLoss') {
      if (!body.itemId || !body.lossDate || Number(body.quantity) <= 0) throw new Error('Thiếu ngày, mặt hàng hoặc số lượng mất.');
      let patientId: string | null = body.patientId || null;
      if (!patientId && body.medicalCode) {
        const patient = await s.from('patients').select('id').eq('medical_code', String(body.medicalCode).trim()).maybeSingle();
        if (patient.error) throw patient.error;
        patientId = patient.data?.id || null;
      }
      const saved = await s.from('losses').insert({
        patient_id: patientId,
        item_id: body.itemId,
        loss_date: body.lossDate,
        quantity: Number(body.quantity),
        reason: body.reason || null,
        resolution: body.resolution || null,
        recorder: body.recorder || session.fullName,
        note: body.note || null
      }).select().single();
      if (saved.error) throw saved.error;
      auditLater(session.fullName, 'MAT_DO', 'LOSS', saved.data.id, String(body.quantity));
      return ok(saved.data);
    }

    if (action === 'deleteLoss') {
      if (!body.lossId) throw new Error('Không xác định được bản ghi mất đồ cần hủy.');
      const current = await s.from('losses').select('*').eq('id', body.lossId).single();
      if (current.error) throw current.error;
      const backup=await s.from('audit_logs').insert({user_name:session.fullName, action:'TRUOC_HUY_MAT_DO',
        entity:'LOSS',entity_id:body.lossId,detail:JSON.stringify(current.data)});
      if(backup.error)throw new Error('Chưa lưu được thông tin đối chiếu. Bản ghi mất đồ vẫn được giữ nguyên.');
      const removed = await s.from('losses').delete().eq('id', body.lossId).select('id').single();
      if (removed.error) throw removed.error;
      await audit(session.fullName, 'HUY_MAT_DO', 'LOSS', body.lossId, JSON.stringify(current.data));
      return ok(true);
    }

    if (action === 'saveInventory') {
      const activeQuery = s.from('patients').select('id',{count:'exact',head:true}).eq('status','ACTIVE');
      const patientResult = body.scope === 'DEPARTMENT' ? await activeQuery.eq('department_id', body.departmentId) : await activeQuery;
      if (patientResult.error) throw patientResult.error;
      if (patientResult.count==null) throw new Error('Chưa đếm được số bệnh nhân.');
      if (!Array.isArray(body.items) || !body.items.length || body.items.some((x:any)=>!x.itemId || ![x.expectedQty,x.actualQty].every(n=>Number.isFinite(Number(n)) && Number(n)>=0))) throw new Error('Kiểm tra lại chi tiết kiểm kê.');
      const inv = await s.from('inventories').insert({ department_id: body.scope === 'DEPARTMENT' ? body.departmentId : null, scope: body.scope, performed_by: body.performedBy, patient_count: patientResult.count, note: body.note }).select().single();
      if (inv.error) throw inv.error;
      const rows = body.items.map((x: any) => ({ inventory_id: inv.data.id, item_id: x.itemId, expected_qty: Number(x.expectedQty), actual_qty: Number(x.actualQty) }));
      const details = await s.from('inventory_items').insert(rows,{count:'exact'}).select('id'); if (details.error || details.count!==rows.length) throw new Error('Đã tạo phiếu kiểm kê '+inv.data.id+' nhưng chưa lưu đủ chi tiết. Kiểm tra trước khi nhập lại.');
      await audit(session.fullName, 'KIEM_KE_CHI_TIET', 'INVENTORY', inv.data.id, JSON.stringify(body.patientItems || []));
      auditLater(session.fullName, 'KIEM_KE', 'INVENTORY', inv.data.id, body.scope);
      return ok({ patientCount: patientResult.count });
    }

    if (action === 'updateInventory') {
      if (!body.inventoryId || !Array.isArray(body.items) || !body.items.length) throw new Error('Thiếu chi tiết kiểm kê cần sửa.');
      if(body.items.some((row:any)=>!row.id || ![row.expectedQty,row.actualQty].every(n=>Number.isFinite(n)&&n>=0))){
        throw new Error('Số lượng kiểm kê không hợp lệ.');
      }
      for (const row of body.items) {
        const query=s.from('inventory_items').update({expected_qty:row.expectedQty,actual_qty:row.actualQty})
          .eq('id',row.id).eq('inventory_id',body.inventoryId);
        if(row.previousExpected!=null)query.eq('expected_qty',row.previousExpected);
        if(row.previousActual!=null)query.eq('actual_qty',row.previousActual);
        const updated=await query.select('id').maybeSingle();
        if(updated.error)throw updated.error;
        if(!updated.data)throw new Error('Chi tiết đã thay đổi. Hãy làm mới để đối chiếu các dòng trước khi lưu tiếp.');
      }
      await audit(session.fullName, 'SUA_KIEM_KE', 'INVENTORY', body.inventoryId, JSON.stringify(body.items));
      return ok(true);
    }

    if (action === 'saveSettings') {
      if (!Array.isArray(body.rows) || !body.rows.length) throw new Error('Chưa có nội dung cài đặt để lưu.');
      const updatedAt = new Date().toISOString();
      const rows = body.rows.map((row: any) => ({ key: row.key, value: row.value, description: row.description, updated_at: updatedAt }));
      const result = await s.from('settings').upsert(rows, { onConflict: 'key' });
      if (result.error) throw result.error;
      return ok(true);
    }
    if (action === 'saveCatalog') {
      const result = await s.from('catalog_items').upsert(body.item, { onConflict: 'code' }).select('id').single();
      if (result.error) throw result.error;
      const stockResult = await s.from('warehouse_stock').upsert({ item_id: result.data.id, quantity: 0, warning_level: 10 }, { onConflict: 'item_id', ignoreDuplicates: true });
      if (stockResult.error) throw stockResult.error;
      return ok(true);
    }
    if (action === 'saveDepartment') {
      const result = await s.from('departments').upsert(body.department, { onConflict: 'code' }); if (result.error) throw result.error; return ok(true);
    }
    if (action === 'saveStaff') {
      const result = await s.from('staff').upsert(body.staff, { onConflict: 'code' }); if (result.error) throw result.error; return ok(true);
    }
    if (action === 'savePackage') {
      const result = await s.from('issue_packages').upsert(body.package, { onConflict: 'code' }); if (result.error) throw result.error; return ok(true);
    }
    if (action === 'savePackageItems') {
      if (!body.packageId) throw new Error('Chưa chọn gói cấp phát.');
      // The form submits every item with an explicit active flag. Use one atomic upsert.
      const rows = (body.items||[]).map((x:any)=>({package_id:body.packageId,item_id:x.itemId,quantity:Math.max(0,Number(x.quantity)),active:Boolean(x.active)}));
      if (rows.length) { const result=await s.from('issue_package_items').upsert(rows,{onConflict:'package_id,item_id'}); if(result.error)throw result.error; }
      return ok(true);
    }
    if (action === 'changePassword') {
      if (!body.password || body.password.length < 8) throw new Error('Mật khẩu mới phải có ít nhất 8 ký tự.');
      const result = await userClient.auth.updateUser({ password: String(body.password) });
      if (result.error) throw result.error;
      return ok(true);
    }
    throw new Error('Chức năng không hợp lệ.');
  } catch (error) { return fail(error); }
}
