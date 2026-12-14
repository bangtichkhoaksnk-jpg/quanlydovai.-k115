-- Read-only. Never stores a second ledger. The JS reader compares milliseconds,
-- uses the last confirmed discharge (not admission_date) and subtracts only
-- returned_qty, even when a shortage was recorded on a partial return.
create or replace function private.linen_loan_rows_v1(p_patient uuid)
returns table(patient_id uuid, item_id uuid, qty numeric)
language sql stable security invoker set search_path = ''
as $$
  with active as materialized (
    select p.id from public.patients p
    where p.status = 'ACTIVE' and (p_patient is null or p.id = p_patient)
  ), discharges as (
    select c.patient_id, max(date_trunc('milliseconds',coalesce(c.created_at,
      (c.collection_date + time '23:59:59') at time zone 'UTC'))) as ended
    from public.collections c join active a on a.id=c.patient_id
    where c.discharged is true group by c.patient_id
  ), movements as (
    select s.patient_id, i.item_id, i.quantity as qty, s.created_at, s.id as slip_id, i.id as line_id, false as returned
    from active a join public.issue_slips s on s.patient_id=a.id
    join public.issue_items i on i.slip_id=s.id
    left join discharges d on d.patient_id=a.id
    where d.ended is null or date_trunc('milliseconds',coalesce(s.created_at,
      (s.issue_date + time '23:59:59') at time zone 'UTC')) > d.ended
    union all
    select c.patient_id, i.item_id, -i.returned_qty, c.created_at, c.id, i.id, true
    from active a join public.collections c on c.patient_id=a.id
    join public.collection_items i on i.collection_id=c.id
    left join discharges d on d.patient_id=a.id
    where d.ended is null or date_trunc('milliseconds',coalesce(c.created_at,
      (c.collection_date + time '23:59:59') at time zone 'UTC')) > d.ended
  ), numbered as (
    select m.*,row_number() over (partition by m.patient_id order by m.returned,m.created_at desc,m.slip_id desc,m.line_id) as pos
    from movements m
  )
  select n.patient_id,n.item_id,sum(n.qty) from numbered n
  group by n.patient_id,n.item_id having sum(n.qty)>0
  order by n.patient_id,min(n.pos)
$$;
revoke all on function private.linen_loan_rows_v1(uuid) from public,anon,authenticated;
grant usage on schema private to service_role;
grant execute on function private.linen_loan_rows_v1(uuid) to service_role,authenticated;

create or replace function public.dashboard_active_loans_v1()
returns jsonb language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object('version',1,'count',count(*),'rows',
    coalesce(jsonb_agg(jsonb_build_array(patient_id,item_id,qty) order by ord),'[]'::jsonb))
  from private.linen_loan_rows_v1(null) with ordinality as t(patient_id,item_id,qty,ord)
$$;
revoke all on function public.dashboard_active_loans_v1() from public,anon,authenticated;
grant execute on function public.dashboard_active_loans_v1() to service_role;

-- One statement per operational view. Daily summaries count all receipts,
-- including those of discharged patients. No history or attachments in the result.
create or replace function public.dashboard_linen_live_v1(p_day date, p_reference boolean, p_overview boolean)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with active as materialized (
    select p.id,p.medical_code,p.full_name,p.gender,p.department_id,
      case when d.id is not null then jsonb_build_object('name',d.name) end as departments,
      p.status,p.admission_date,p.note,p.updated_at,p.created_at,
      (select count(*) from public.collections c where c.patient_id=p.id) as collection_revision,
      (select c.id from public.collections c where c.patient_id=p.id and c.discharged
         order by coalesce(c.created_at,(c.collection_date+time '23:59:59') at time zone 'UTC') desc,c.id desc limit 1) as episode
    from public.patients p left join public.departments d on d.id=p.department_id
    where p.status='ACTIVE'
  )
  select jsonb_build_object(
    'version',1,'day',p_day,'balances',public.dashboard_active_loans_v1(),
    'patients',coalesce((select jsonb_agg(a order by a.created_at desc,a.id desc) from active a),'[]'),
    'stock',coalesce((select jsonb_agg(to_jsonb(w) || jsonb_build_object('catalog_items',to_jsonb(i))
      order by w.updated_at desc,w.item_id) from public.warehouse_stock w
      left join public.catalog_items i on i.id=w.item_id),'[]'),
    'reference',case when p_reference then jsonb_build_object(
      'settings',coalesce((select jsonb_agg(s order by s.key) from public.settings s),'[]'),
      'items',coalesce((select jsonb_agg(i order by i.sort_order,i.id) from public.catalog_items i),'[]'),
      'staff',coalesce((select jsonb_agg(s order by s.full_name,s.id) from public.staff s),'[]'),
      'departments',coalesce((select jsonb_agg(d order by d.sort_order,d.id) from public.departments d),'[]'),
      'packages',coalesce((select jsonb_agg(p order by p.sort_order,p.id) from public.issue_packages p),'[]'),
      'packageItems',coalesce((select jsonb_agg(p order by p.package_id,p.item_id) from public.issue_package_items p),'[]')
    ) end,
    'overview',case when p_overview then jsonb_build_object(
      'admitted',(select count(*) from public.patients where admission_date=p_day),
      'discharged',(select count(*) from public.patients where discharge_date=p_day),
      'linen',coalesce((select sum(ii.quantity) from public.issue_slips s
        join public.issue_items ii on ii.slip_id=s.id join public.catalog_items i on i.id=ii.item_id
        where s.issue_date=p_day and i.item_type='LINEN'),0),
      'supply',coalesce((select sum(ii.quantity) from public.issue_slips s
        join public.issue_items ii on ii.slip_id=s.id join public.catalog_items i on i.id=ii.item_id
        where s.issue_date=p_day and i.item_type='SUPPLY'),0),
      'returned',coalesce((select sum(ci.returned_qty) from public.collections c
        join public.collection_items ci on ci.collection_id=c.id where c.collection_date=p_day),0),
      'lost',coalesce((select sum(l.quantity) from public.losses l where l.loss_date=p_day),0)
    ) end
  )
$$;
revoke all on function public.dashboard_linen_live_v1(date,boolean,boolean) from public,anon,authenticated;
grant execute on function public.dashboard_linen_live_v1(date,boolean,boolean) to service_role;
