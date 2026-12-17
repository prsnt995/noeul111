-- Only orders placed through the rewards RPC participate. Older orders are untouched.
alter table app.reward_points add column if not exists reversal_due integer not null default 0 check (reversal_due >= 0);
alter table app.orders add column if not exists points_spent integer check (points_spent >= 0);
alter table app.orders add column if not exists points_credited integer not null default 0;
alter table app.orders add column if not exists points_returned boolean not null default false;

create or replace function app.reward_balance(p_user_id uuid) returns integer
language sql stable set search_path = pg_catalog, app as $$
  select coalesce((select balance from app.reward_points where user_id=p_user_id), 0)
$$;

create or replace function app.place_reward_order(
  p_user_id uuid, p_order_number text, p_idempotency_key text, p_request_hash text,
  p_subtotal integer, p_discount integer, p_shipping integer, p_amount integer,
  p_coupon_code text, p_address jsonb, p_items jsonb, p_points integer
) returns jsonb language plpgsql set search_path = pg_catalog, app as $$
declare
  result jsonb;
  oid uuid;
  remaining integer;
begin
  if p_points is null or p_points < 0 or p_points > p_discount then raise exception 'INVALID_POINTS'; end if;
  result := app.place_order(p_user_id,p_order_number,p_idempotency_key,p_request_hash,
    p_subtotal,p_discount,p_shipping,p_amount,p_coupon_code,p_address,p_items);
  if result->>'outcome' is distinct from 'created' then return result; end if;
  oid := (result->>'order_id')::uuid;
  if p_points > 0 then
    update app.reward_points set balance=balance-p_points, total_used=total_used+p_points
      where user_id=p_user_id and balance>=p_points returning balance into remaining;
    if not found then raise exception 'INSUFFICIENT_POINTS'; end if;
    insert into app.reward_points_log(user_id,order_id,points_change,balance_after,reason)
      values(p_user_id,oid,-p_points,remaining,'주문 사용');
  end if;
  update app.orders set points_spent=p_points where id=oid;
  return result;
end;
$$;

-- Run under the order lock. A reversal after points were used offsets future credits.
create or replace function app.sync_order_rewards() returns trigger language plpgsql
security definer set search_path = pg_catalog, app as $$
declare
  target integer;
  refund integer := 0;
  delta integer;
  remaining integer;
  net_paid integer;
begin
  if new.points_spent is null or new.points_returned then return new; end if;
  if new.status in ('canceled','expired','refunded') then
    target := 0;
    refund := new.points_spent;
    new.points_returned := true;
  elsif new.status in ('paid','processing','shipped','delivered') then
    select balance_amount into net_paid from app.payments where order_id=new.id;
    target := case when least(new.amount, coalesce(net_paid,new.amount))-new.shipping >= 50000 then 900 else 0 end;
  else return new;
  end if;
  delta := target-new.points_credited+refund;
  if target<>new.points_credited or refund>0 then
    insert into app.reward_points(user_id) values(new.user_id) on conflict(user_id) do nothing;
    update app.reward_points set
      balance=greatest(0,balance-reversal_due+delta),
      reversal_due=greatest(0,reversal_due-balance-delta),
      total_earned=total_earned+target-new.points_credited,
      total_used=total_used-refund
    where user_id=new.user_id returning balance into remaining;
    insert into app.reward_points_log(user_id,order_id,points_change,balance_after,reason)
      values(new.user_id,new.id,delta,remaining,case when target>0 then '구매 적립' else '취소 및 환불 정산' end);
    new.points_credited := target;
  end if;
  return new;
end;
$$;
drop trigger if exists sync_order_rewards on app.orders;
create trigger sync_order_rewards before update of status on app.orders
  for each row execute function app.sync_order_rewards();

revoke all on function app.reward_balance(uuid), app.place_reward_order(uuid,text,text,text,integer,integer,integer,integer,text,jsonb,jsonb,integer), app.sync_order_rewards() from public, anon, authenticated;
grant execute on function app.reward_balance(uuid), app.place_reward_order(uuid,text,text,text,integer,integer,integer,integer,text,jsonb,jsonb,integer) to noeul_api, service_role;
notify pgrst, 'reload schema';
