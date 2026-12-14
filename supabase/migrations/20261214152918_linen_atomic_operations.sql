-- Authenticated staff only. Keep the existing stock RPC, RLS, document numbers,
-- return/loss rules and audit vocabulary. Errors roll back the whole operation.
create or replace function public.linen_issue_v1(p jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  actor text;
  code text := btrim(p->>'medicalCode');
  person public.patients%rowtype;
  slip public.issue_slips%rowtype;
  line record;
  current_line uuid;
  is_new boolean;
  readmitted boolean;
  appended boolean := false;
  last_exit public.collections%rowtype;
  stamp timestamptz;
begin
  select full_name into actor from public.profiles where id=(select auth.uid()) and active;
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if nullif(code,'') is null or nullif(btrim(p->>'fullName'),'') is null or
     nullif(p->>'issuer','') is null or nullif(p->>'issueDate','') is null or
     nullif(p->>'departmentId','') is null or nullif(p->>'admissionDate','') is null or
     jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items')=0
  then raise exception 'Thiếu thông tin cấp phát.'; end if;
  if exists(select 1 from jsonb_array_elements(p->'items') x
            where nullif(x->>'itemId','') is null or jsonb_typeof(x->'quantity') is distinct from 'number'
                  or (x->>'quantity')::numeric<=0)
  then raise exception 'Số lượng cấp phát phải lớn hơn 0.'; end if;

  -- The unique medical code serializes first admissions, then the patient row
  -- serializes appends, partial collections and discharges for this stay.
  select * into person from public.patients where medical_code=code for update;
  if not found then
    insert into public.patients(medical_code,full_name,gender,department_id,admission_date,status,note)
    values(code,btrim(p->>'fullName'),p->>'gender',(p->>'departmentId')::uuid,
           (p->>'admissionDate')::date,'ACTIVE',nullif(p->>'patientNote',''))
    on conflict (medical_code) do nothing returning * into person;
    is_new:=found;
    if not is_new then
      select * into strict person from public.patients where medical_code=code for update;
    end if;
  else
    is_new:=false;
  end if;
  readmitted:=person.status='DISCHARGED';
  select * into last_exit from public.collections where patient_id=person.id and discharged
    order by coalesce(created_at,(collection_date+time '23:59:59') at time zone 'UTC') desc,id desc limit 1;
  if nullif(p->>'patientId','') is not null and
     ((p->>'patientId')::uuid<>person.id or readmitted or
      (not (p ? 'episode') or (p->>'episode')::uuid is distinct from last_exit.id))
  then raise exception 'Đợt điều trị đã thay đổi. Hãy làm mới trước khi cấp thêm.'; end if;
  if not is_new then
    update public.patients set full_name=btrim(p->>'fullName'),gender=p->>'gender',
      department_id=(p->>'departmentId')::uuid,admission_date=(p->>'admissionDate')::date,
      status='ACTIVE',discharge_date=null,note=nullif(p->>'patientNote',''),updated_at=clock_timestamp()
    where id=person.id;
  end if;
  if not is_new and not readmitted then
    select * into slip from public.issue_slips s
    where s.patient_id=person.id and (last_exit.id is null or
      date_trunc('milliseconds',coalesce(s.created_at,(s.issue_date+time '23:59:59') at time zone 'UTC')) >
      date_trunc('milliseconds',coalesce(last_exit.created_at,(last_exit.collection_date+time '23:59:59') at time zone 'UTC')))
    order by s.created_at desc,s.id desc limit 1 for update;
    appended:=found;
  end if;
  perform public.apply_stock_transaction(p->'items','ADMISSION_ISSUE',(p->>'issueDate')::date,person.id,
    nullif(p->>'departmentName',''),p->>'issuer',coalesce(nullif(p->>'note',''),nullif(p->>'packageName','')));
  if not appended then
    stamp:=clock_timestamp();
    if last_exit.id is not null then
      stamp:=greatest(stamp,date_trunc('milliseconds',coalesce(last_exit.created_at,
        (last_exit.collection_date+time '23:59:59') at time zone 'UTC'))+interval '1 millisecond');
    end if;
    insert into public.issue_slips(slip_no,patient_id,issue_date,issuer,receiver,package_name,note,image_url,created_at)
      values(p->>'slipNo',person.id,(p->>'issueDate')::date,p->>'issuer',p->>'receiver',
        p->>'packageName',p->>'note',nullif(p->>'imageUrl',''),stamp) returning * into slip;
  end if;
  for line in select (x->>'itemId')::uuid as item_id,sum((x->>'quantity')::numeric) as qty
              from jsonb_array_elements(p->'items') x group by 1 order by 1
  loop
    select id into current_line from public.issue_items
      where slip_id=slip.id and item_id=line.item_id order by id desc limit 1 for update;
    if found then
      update public.issue_items set quantity=quantity+line.qty where id=current_line;
    else
      insert into public.issue_items(slip_id,item_id,quantity) values(slip.id,line.item_id,line.qty);
    end if;
  end loop;
  insert into public.audit_logs(user_name,action,entity,entity_id,detail)
    values(actor,case when appended then 'BO_SUNG_PHIEU_CU' when readmitted then 'TAI_NHAP_VIEN_CAP_PHAT'
      else 'CAP_PHAT' end,'ISSUE',slip.id::text,slip.slip_no);
  return jsonb_build_object('slipNo',slip.slip_no,'appended',appended,'reAdmitted',readmitted,
    'itemCount',jsonb_array_length(p->'items'));
end
$$;
revoke all on function public.linen_issue_v1(jsonb) from public,anon;
grant execute on function public.linen_issue_v1(jsonb) to authenticated;

create or replace function public.linen_collect_v1(p jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  actor text;
  person public.patients%rowtype;
  cid uuid;
  missing jsonb;
  exited boolean:=coalesce((p->>'discharged')::boolean,false);
  last_exit uuid;
  stamp timestamptz;
begin
  select full_name into actor from public.profiles where id=(select auth.uid()) and active;
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if nullif(btrim(p->>'collector'),'') is null or nullif(p->>'date','') is null
     or jsonb_typeof(p->'items') is distinct from 'array'
  then raise exception 'Thông tin thu gom không hợp lệ.'; end if;
  select * into person from public.patients where id=(p->>'patientId')::uuid and status='ACTIVE' for update;
  if not found then raise exception 'Không tìm thấy bệnh nhân đang điều trị.'; end if;
  select id into last_exit from public.collections where patient_id=person.id and discharged
    order by coalesce(created_at,(collection_date+time '23:59:59') at time zone 'UTC') desc,id desc limit 1;
  if not (p ? 'episode') or (p->>'episode')::uuid is distinct from last_exit then
    raise exception 'Đợt điều trị đã thay đổi. Hãy làm mới trước khi thu gom.';
  end if;

  -- A zero return leaves the same quantity outstanding, but has already
  -- recorded a shortage. Reject a second submission of that earlier form.
  if not (p ? 'collectionRevision') or (p->>'collectionRevision')::bigint is distinct from
      (select count(*) from public.collections c where c.patient_id=person.id) then
    raise exception 'Phiếu thu gom đã thay đổi. Hãy làm mới và đối chiếu lại.';
  end if;
  -- Recompute after taking the lock. Refuse stale lists, duplicate items and
  -- incorrect quantities. Do not count missing items as goods returned.
  if exists(
    with requested as (
      select (x->>'itemId')::uuid as item_id,(x->>'borrowedQty')::numeric as borrowed,
        (x->>'returnedQty')::numeric as paid,count(*) over(partition by (x->>'itemId')::uuid) as copies
      from jsonb_array_elements(p->'items') x
    )
    select 1 from private.linen_loan_rows_v1(person.id) b full join requested r using(item_id)
    where r.copies is distinct from 1 or b.qty is null or r.borrowed is distinct from b.qty
       or r.paid is null or r.paid<0 or r.paid>b.qty
  ) then raise exception 'Số đồ đang mượn đã thay đổi. Hãy làm mới và đối chiếu trước khi thu gom.'; end if;

  stamp:=clock_timestamp();
  select greatest(stamp,max(created_at)) into stamp from public.issue_slips where patient_id=person.id;
  insert into public.collections(patient_id,collection_date,collector,deliverer,discharged,note,image_url,created_at)
    values(person.id,(p->>'date')::date,btrim(p->>'collector'),p->>'deliverer',exited,p->>'note',
           nullif(p->>'imageUrl',''),stamp) returning id into cid;
  insert into public.collection_items(collection_id,item_id,borrowed_qty,returned_qty,missing_qty)
    select cid,(x->>'itemId')::uuid,(x->>'borrowedQty')::numeric,(x->>'returnedQty')::numeric,
      (x->>'borrowedQty')::numeric-(x->>'returnedQty')::numeric
    from jsonb_array_elements(p->'items') x;
  insert into public.losses(patient_id,collection_id,item_id,loss_date,quantity,reason,resolution,recorder)
    select person.id,cid,i.item_id,(p->>'date')::date,i.missing_qty,p->>'reason',p->>'resolution',actor
    from public.collection_items i where i.collection_id=cid and i.missing_qty>0;
  select coalesce(jsonb_agg(jsonb_build_object('collection_id',cid,'item_id',i.item_id,
    'borrowed_qty',i.borrowed_qty,'returned_qty',i.returned_qty,'missing_qty',i.missing_qty)),'[]')
    into missing from public.collection_items i where i.collection_id=cid and i.missing_qty>0;
  if exited then
    update public.patients set status='DISCHARGED',discharge_date=(p->>'date')::date,updated_at=clock_timestamp()
      where id=person.id;
  end if;
  insert into public.audit_logs(user_name,action,entity,entity_id,detail)
    values(actor,'THU_GOM_RA_VIEN','PATIENT',person.id::text,'Thiếu '||jsonb_array_length(missing)||' loại');
  return jsonb_build_object('collectionId',cid,'lossCount',jsonb_array_length(missing),'missing',missing);
end
$$;
revoke all on function public.linen_collect_v1(jsonb) from public,anon;
grant execute on function public.linen_collect_v1(jsonb) to authenticated;
