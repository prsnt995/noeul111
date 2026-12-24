-- The order RPC already locks the coupon row before inserting. Recheck the
-- buyer in that transaction, including competing first-order checkouts.
create or replace function app.check_first_coupon() returns trigger language plpgsql
security invoker set search_path = '' as $$
begin
  if new.user_id is null or exists (
    select 1 from app.orders o where o.user_id = new.user_id
      and (o.status not in ('expired','canceled') or o.paid_at is not null)
  ) then
    raise exception 'FIRST_ORDER_ONLY' using errcode='P0001';
  end if;
  return new;
end;
$$;
revoke all on function app.check_first_coupon() from public, anon, authenticated;
create or replace trigger check_first_coupon before insert on app.orders
for each row when (new.coupon_code = 'NOEUL10')
execute function app.check_first_coupon();
