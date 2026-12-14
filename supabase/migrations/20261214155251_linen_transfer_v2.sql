-- The authenticated caller can read only their own active profile.
create or replace function public.linen_current_profile_v2()
returns jsonb language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object('id',p.id,'full_name',p.full_name,'role',p.role,'active',p.active)
  from public.profiles p where p.id=(select auth.uid()) and p.active
$$;
revoke all on function public.linen_current_profile_v2() from public,anon,authenticated;
grant execute on function public.linen_current_profile_v2() to authenticated;

-- Single MVCC snapshot through the original audited calculation. The 64 buckets
-- are variable length. Inserting a new patient cannot reorder unrelated buckets.
-- The caller sends only SHA-256 digests of previously validated JSON in memory.
create or replace function public.dashboard_linen_delta_v2(p_day date,p_seen jsonb)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with snap as materialized (
    select public.dashboard_linen_live_v1(p_day,true,true) as j
  ), rows_in as materialized (
    select val->>0 pid,val->>1 item,val->2 qty,ord
    from snap, lateral jsonb_array_elements(j#>'{balances,rows}') with ordinality a(val,ord)
  ), codes as materialized (
    select item,row_number() over(order by item)-1 idx from (select distinct item from rows_in) codes_in
  ), grouped as (
    select pid,jsonb_agg(jsonb_build_array(idx,qty) order by ord) as loans
    from rows_in join codes using(item) group by pid
  ), people as materialized (
    select val,ord,get_byte(uuid_send((val->>'id')::uuid),0)%64 as bucket
    from snap, lateral jsonb_array_elements(j->'patients') with ordinality a(val,ord)
  ), columns_used as materialized (
    -- Send each field name once. The snapshot has one fixed patient projection.
    select array_agg(k order by k) as names
    from jsonb_object_keys((select val from people limit 1)) as t(k)
  ), sections as (
    select 'p'||bucket k,jsonb_agg(jsonb_build_array(
      (select jsonb_agg(val->k order by n) from unnest(names) with ordinality f(k,n)),
      coalesce(loans,'[]'::jsonb)) order by ord)::text body
    from people cross join columns_used left join grouped on pid=val->>'id' group by bucket
    union all select 'stock',(j->'stock')::text from snap
    union all select 'reference',(j->'reference')::text from snap
  ), signed as materialized (
    select k,body,encode(sha256(convert_to(body,'UTF8')),'hex') as digest from sections
  )
  select jsonb_build_object(
    'version',2,'day',j->'day','overview',j->'overview',
    'patients',jsonb_array_length(j->'patients'),'count',j#>'{balances,count}',
    'fields',coalesce((select to_jsonb(names) from columns_used),'[]'::jsonb),
    'sequence',coalesce((select jsonb_agg(bucket order by ord) from people),'[]'::jsonb),
    'items',coalesce((select jsonb_agg(item order by idx) from codes),'[]'::jsonb),
    'parts',(select jsonb_object_agg(k,jsonb_build_array(digest,
      case when p_seen->>k=digest then null else body end)) from signed)
  ) from snap
$$;
revoke all on function public.dashboard_linen_delta_v2(date,jsonb) from public,anon,authenticated;
grant execute on function public.dashboard_linen_delta_v2(date,jsonb) to service_role;

-- Same date boundaries and display keys as the two prior PostgREST reads.
-- The server checks ADMIN first. Never grant this summary to a browser role.
create or replace function public.linen_report_summary_v2(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with slips as materialized (
    select id,created_at from public.issue_slips
    where (p_from is null or issue_date>=p_from) and (p_to is null or issue_date<=p_to)
  ), regular as (
    select item_id,sum(quantity) as quantity,min(first_seen) as pos,
           bool_and(quantity=trunc(quantity)) as exact
    from (select l.item_id,l.quantity,row_number() over(order by s.created_at desc,s.id desc,l.id) first_seen
      from slips s join public.issue_items l on l.slip_id=s.id) lines group by item_id
  ), urgent as (
    select item_id,sum(out_qty) as out_qty,min(first_seen) as pos,
           bool_and(out_qty=trunc(out_qty)) as exact
    from (select item_id,out_qty,row_number() over(order by created_at desc,id desc) first_seen
      from public.warehouse_transactions where transaction_type='EMERGENCY_ISSUE'
      and (p_from is null or transaction_date>=p_from) and (p_to is null or transaction_date<=p_to)) t
    group by item_id
  )
  select jsonb_build_object(
    'version',2,'slips',(select count(*) from slips),
    'settings',coalesce((select jsonb_agg(s order by s.key) from public.settings s),'[]'::jsonb),
    'integral',not exists(select 1 from regular where not exact)
      and not exists(select 1 from urgent where not exact),
    'regular',coalesce((select jsonb_agg(jsonb_build_object('quantity',r.quantity,
      'catalog_items',case when i.id is not null then jsonb_build_object('id',i.id,'code',i.code,
      'name',i.name,'unit',i.unit,'item_type',i.item_type) end) order by r.pos)
      from regular r left join public.catalog_items i on i.id=r.item_id),'[]'::jsonb),
    'urgent',coalesce((select jsonb_agg(jsonb_build_object('out_qty',u.out_qty,
      'catalog_items',case when i.id is not null then jsonb_build_object('code',i.code,
      'name',i.name,'unit',i.unit,'item_type',i.item_type) end) order by u.pos)
      from urgent u left join public.catalog_items i on i.id=u.item_id),'[]'::jsonb)
  )
$$;
revoke all on function public.linen_report_summary_v2(date,date) from public,anon,authenticated;
grant execute on function public.linen_report_summary_v2(date,date) to service_role;
