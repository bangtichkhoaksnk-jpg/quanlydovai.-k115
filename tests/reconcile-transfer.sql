-- Run as database owner or the server role. Read only. Never export row data.
with params as (select (now() at time zone 'Asia/Ho_Chi_Minh')::date as day),
baseline as materialized (
  select public.dashboard_linen_live_v1(day,true,true) as b from params
), response as materialized (
  select public.dashboard_linen_delta_v2(day,'{}'::jsonb) as j from params
), parts as materialized (
  select k,(v->>1)::jsonb as body,
    encode(sha256(convert_to(v->>1,'UTF8')),'hex')=v->>0 as hash_ok
  from response,jsonb_each(j->'parts') section(k,v)
), ordering as materialized (
  select 'p'||k as k,ord,(row_number() over(partition by k order by ord)-1)::int as pos
  from response,jsonb_array_elements_text(j->'sequence') with ordinality x(k,ord)
), restored as materialized (
  select ord,(select jsonb_object_agg(key,body->pos->0->(n::int-1))
     from jsonb_array_elements_text(j->'fields') with ordinality fields(key,n)) as person,
     body->pos->1 as loans
  from ordering join parts using(k) cross join response
), values_back as materialized (
  select (person->>'id')::uuid as id,j->'items'->((line->>0)::int) as item,line->1 as qty,n
  from restored cross join response cross join lateral jsonb_array_elements(loans) with ordinality vals(line,n)
), checks as (
  select
    jsonb_array_length(b->'patients')=(j->>'patients')::int and
    coalesce((select jsonb_agg(person order by ord) from restored),'[]'::jsonb)=b->'patients' as patients_match,
    (select count(*) from values_back)=(j->>'count')::int and
    coalesce((select jsonb_agg(jsonb_build_array(id,item,qty) order by id,n) from values_back),'[]'::jsonb)=b#>'{balances,rows}' as loans_match,
    (select body from parts where k='reference')=b->'reference' as reference_match,
    (select body from parts where k='stock')=b->'stock' as stock_match,
    (select bool_and(hash_ok) from parts) as hashes_match,
    j->'overview'=b->'overview' and j->'day'=b->'day' as daily_match
  from baseline cross join response
)
select day,checks.*,
  (j->>'patients')::int as patients,(j->>'count')::int as loan_pairs,
  (select sum((v->>'quantity')::numeric) from parts cross join lateral
     jsonb_array_elements(case when k='stock' then body else '[]'::jsonb end) v) as stock,
  coalesce((select sum(qty::text::numeric) from values_back),0) as outstanding,
  (j#>>'{overview,returned}')::numeric as returned,(j#>>'{overview,lost}')::numeric as lost,
  octet_length(b::text) as previous_bytes,octet_length(j::text) as new_bytes
from checks cross join params cross join response cross join baseline;
