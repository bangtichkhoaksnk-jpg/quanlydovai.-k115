-- Read only. Run on the target as a database owner after installing the read
-- functions and before enabling LINEN_LIVE_V1. Only aggregate results leave SQL.
-- Change the date expression to check a different business day.
with
params as (select (now() at time zone 'Asia/Ho_Chi_Minh')::date as day),
snap as materialized (
  select public.dashboard_linen_live_v1(day,true,true) as j from params
),
cutoffs as (
  select c.patient_id,max(trunc(1000*extract(epoch from coalesce(c.created_at,
    (c.collection_date+time '23:59:59') at time zone 'UTC')))) as ended
  from public.collections c where c.discharged group by 1
),
issued as (
  select s.patient_id,i.item_id,sum(i.quantity) as n
  from public.issue_slips s join public.issue_items i on i.slip_id=s.id
  join public.patients p on s.patient_id=p.id and p.status='ACTIVE'
  left join cutoffs d on d.patient_id=s.patient_id
  where d.ended is null or trunc(1000*extract(epoch from coalesce(s.created_at,
    (s.issue_date+time '23:59:59') at time zone 'UTC')))>d.ended
  group by 1,2
),
paid as (
  select c.patient_id,i.item_id,sum(i.returned_qty) as n
  from public.collections c join public.collection_items i on i.collection_id=c.id
  join public.patients p on c.patient_id=p.id and p.status='ACTIVE'
  left join cutoffs d on d.patient_id=c.patient_id
  where d.ended is null or trunc(1000*extract(epoch from coalesce(c.created_at,
    (c.collection_date+time '23:59:59') at time zone 'UTC')))>d.ended
  group by 1,2
),
old_values(kind,owner_id,item_id,n) as (
  select 'stock',null::uuid,item_id,quantity from public.warehouse_stock
  union all
  select 'outstanding',i.patient_id,i.item_id,i.n-coalesce(r.n,0) from issued i
    left join paid r using(patient_id,item_id) where i.n>coalesce(r.n,0)
  union all
  select 'collected',null,null,coalesce(sum(i.returned_qty),0) from public.collection_items i
    join public.collections c on c.id=i.collection_id where c.collection_date=(select day from params)
  union all
  select 'lost',null,null,coalesce(sum(quantity),0) from public.losses where loss_date=(select day from params)
),
new_values(kind,owner_id,item_id,n) as (
  select 'stock',null::uuid,(r->>'item_id')::uuid,(r->>'quantity')::numeric
  from snap, lateral jsonb_array_elements(j->'stock') r
  union all
  select 'outstanding',(r->>0)::uuid,(r->>1)::uuid,(r->>2)::numeric
  from snap, lateral jsonb_array_elements(j#>'{balances,rows}') r
  union all
  select 'collected',null,null,(j#>>'{overview,returned}')::numeric from snap
  union all
  select 'lost',null,null,(j#>>'{overview,lost}')::numeric from snap
),
differences as (
 (select * from old_values except all select * from new_values)
 union all
 (select * from new_values except all select * from old_values)
),
checks as (
 select
   (select count(*) from differences) as mismatched_rows,
   (select count(*) from public.patients where status='ACTIVE')=jsonb_array_length(j->'patients') as complete_census,
   (j#>>'{balances,count}')::bigint=jsonb_array_length(j#>'{balances,rows}') as complete_loans,
   not exists(select 1 from new_values where n is null or (kind in ('stock','outstanding') and item_id is null)) as valid_rows,
   not exists(select 1 from public.warehouse_stock where quantity<0) as stock_nonnegative
 from snap
)
select day,kind,
  coalesce((select sum(n) from old_values old where old.kind=k.kind),0) as before_qty,
  coalesce((select sum(n) from new_values new where new.kind=k.kind),0) as after_qty,
  (select count(*) from differences d where d.kind=k.kind) as differences,
  mismatched_rows=0 and complete_census and complete_loans and valid_rows and stock_nonnegative as all_passed
from (values('stock'),('outstanding'),('collected'),('lost')) k(kind) cross join params cross join checks order by kind;
