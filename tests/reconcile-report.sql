-- Only totals and discrepancy counts are returned. Compare the rows that
-- feed the existing JS report, including the separate emergency issue key.
with today as (select (now() at time zone 'Asia/Ho_Chi_Minh')::date as d),
ranges as (
  select 'day' as period,d as lo,d as hi from today
  union all select 'month',date_trunc('month',d)::date,d from today
  union all select 'all',null::date,null::date
), output as materialized (
  select period,lo,hi,public.linen_report_summary_v2(lo,hi) as report from ranges
), old_slips as materialized (
  select period,s.id from ranges cross join public.issue_slips s
  where (lo is null or issue_date>=lo) and (hi is null or issue_date<=hi)
), old_groups as (
  select period,'regular' as kind,i.id::text as id,i.code,i.name,i.unit,i.item_type::text as item_type,
    sum(l.quantity) as qty from old_slips s join public.issue_items l on l.slip_id=s.id
    left join public.catalog_items i on i.id=l.item_id group by period,i.id,i.code,i.name,i.unit,i.item_type
  union all
  select period,'urgent',null::text,i.code,i.name,i.unit,i.item_type::text,sum(t.out_qty)
    from ranges cross join public.warehouse_transactions t left join public.catalog_items i on t.item_id=i.id
    where t.transaction_type='EMERGENCY_ISSUE' and (lo is null or t.transaction_date>=lo)
    and (hi is null or t.transaction_date<=hi) group by period,i.code,i.name,i.unit,i.item_type
), new_groups as (
  select period,kind,v#>>'{catalog_items,id}',v#>>'{catalog_items,code}',v#>>'{catalog_items,name}',
    v#>>'{catalog_items,unit}',v#>>'{catalog_items,item_type}',coalesce(v->>'quantity',v->>'out_qty')::numeric as qty
  from output cross join (values('regular'),('urgent')) as kinds(kind) cross join lateral jsonb_array_elements(report->kind) v
), diff as (
  (select * from old_groups except all select * from new_groups)
  union all (select * from new_groups except all select * from old_groups)
)
select period,(report->>'slips')::bigint as slips,
  (report->>'slips')::bigint=(select count(*) from old_slips s where s.period=o.period) as slips_match,
  (select count(*) from diff d where d.period=o.period) as differences,
  (select coalesce(sum(qty),0) from new_groups n where n.period=o.period and n.kind='regular') as regular_qty,
  (select coalesce(sum(qty),0) from new_groups n where n.period=o.period and n.kind='urgent') as urgent_qty,
  (report->>'integral')::boolean as integral from output o order by period;
