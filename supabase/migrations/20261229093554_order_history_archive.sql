-- Archived test orders remain available to payment and refund processing.
alter table app.orders add column history_archived boolean not null default false;

create or replace function app.admin_totals()
returns jsonb
language sql
stable
security definer
set search_path = app, public
as $$
  with b as (
    select (date_trunc('day',   now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul') as day_start,
           (date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul') as month_start
  ),
  refunds as (
    select order_id, sum(amount)::int as refunded
      from app.payment_refunds
     where status = 'completed'
     group by order_id
  ),
  o as (
    select id, status, created_at, paid_at, amount from app.orders where history_archived = false
  ),
  paid as (
    select o.amount - coalesce(r.refunded, 0) as amount,
           coalesce(o.paid_at, o.created_at) as paid_at
      from o
      left join refunds r on r.order_id = o.id
     where o.status in ('paid', 'processing', 'shipped', 'delivered')
  )
  select jsonb_build_object(
    'revenue_today', coalesce((select sum(amount) from paid, b where paid_at >= b.day_start), 0),
    'revenue_month', coalesce((select sum(amount) from paid, b where paid_at >= b.month_start), 0),
    'revenue_all',   coalesce((select sum(amount) from paid), 0),
    'orders_today',  (select count(*) from o, b where created_at >= b.day_start),
    'orders_month',  (select count(*) from o, b where created_at >= b.month_start),
    'orders_all',    (select count(*) from o),
    'status_counts', (
      select coalesce(jsonb_object_agg(status, c), '{}'::jsonb)
        from (select status, count(*)::int as c from o group by status) s
    )
  );
$$;

notify pgrst, 'reload schema';