create table if not exists public.reward_coupons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  code text not null unique,
  points_redeemed integer not null check (points_redeemed between 100 and 10000 and points_redeemed % 100 = 0),
  discount_amount numeric(10,2) not null check (discount_amount > 0),
  status text not null default 'available' check (status in ('available', 'reserved', 'used')),
  order_id uuid unique references public.orders(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists reward_coupons_user_status_idx
  on public.reward_coupons (user_id, status, created_at desc);

alter table public.orders
  add column if not exists reward_coupon_id uuid references public.reward_coupons(id) on delete set null,
  add column if not exists reward_coupon_code text not null default '',
  add column if not exists reward_coupon_discount_amount numeric(10,2) not null default 0
    check (reward_coupon_discount_amount >= 0);

create or replace function public.redeem_loyalty_points_for_coupon(
  p_user_id uuid,
  p_points integer,
  p_code text
)
returns setof public.reward_coupons
language plpgsql
security invoker
set search_path = public
as $$
begin
  if p_points < 100 or p_points > 10000 or p_points % 100 <> 0 then
    raise exception 'Points must be redeemed in 100-point increments.' using errcode = '22023';
  end if;

  update public.users
  set loyalty_points = loyalty_points - p_points,
      updated_at = now()
  where id = p_user_id and loyalty_points >= p_points;

  if not found then
    raise exception 'Not enough reward points.' using errcode = 'P0001';
  end if;

  return query
  insert into public.reward_coupons (user_id, code, points_redeemed, discount_amount)
  values (p_user_id, p_code, p_points, p_points * 0.5)
  returning *;
end;
$$;

create or replace function public.claim_reward_coupon(
  p_user_id uuid,
  p_code text,
  p_max_discount numeric
)
returns setof public.reward_coupons
language sql
security invoker
set search_path = public
as $$
  update public.reward_coupons
  set status = 'reserved'
  where user_id = p_user_id
    and upper(code) = upper(p_code)
    and status = 'available'
    and discount_amount <= p_max_discount
  returning *;
$$;

create or replace function public.attach_reward_coupon_order(p_coupon_id uuid, p_order_id uuid)
returns boolean
language sql
security invoker
set search_path = public
as $$
  with attached as (
    update public.reward_coupons
    set order_id = p_order_id
    where id = p_coupon_id and status = 'reserved' and order_id is null
    returning id
  ) select exists(select 1 from attached);
$$;

create or replace function public.release_reward_coupon_claim(p_coupon_id uuid, p_user_id uuid)
returns boolean
language sql
security invoker
set search_path = public
as $$
  with released as (
    update public.reward_coupons
    set status = 'available'
    where id = p_coupon_id and user_id = p_user_id and status = 'reserved' and order_id is null
    returning id
  ) select exists(select 1 from released);
$$;

create or replace function public.release_reward_coupon_for_order(p_order_id uuid)
returns boolean
language sql
security invoker
set search_path = public
as $$
  with released as (
    update public.reward_coupons
    set status = 'available', order_id = null
    where order_id = p_order_id and status = 'reserved'
    returning id
  ) select exists(select 1 from released);
$$;

create or replace function public.consume_reward_coupon_for_order(p_order_id uuid)
returns boolean
language sql
security invoker
set search_path = public
as $$
  with consumed as (
    update public.reward_coupons
    set status = 'used'
    where order_id = p_order_id and status = 'reserved'
    returning id
  ) select exists(select 1 from consumed);
$$;

revoke all on function public.redeem_loyalty_points_for_coupon(uuid, integer, text) from public, anon, authenticated;
revoke all on function public.claim_reward_coupon(uuid, text, numeric) from public, anon, authenticated;
revoke all on function public.attach_reward_coupon_order(uuid, uuid) from public, anon, authenticated;
revoke all on function public.release_reward_coupon_claim(uuid, uuid) from public, anon, authenticated;
revoke all on function public.release_reward_coupon_for_order(uuid) from public, anon, authenticated;
revoke all on function public.consume_reward_coupon_for_order(uuid) from public, anon, authenticated;
grant execute on function public.redeem_loyalty_points_for_coupon(uuid, integer, text) to service_role;
grant execute on function public.claim_reward_coupon(uuid, text, numeric) to service_role;
grant execute on function public.attach_reward_coupon_order(uuid, uuid) to service_role;
grant execute on function public.release_reward_coupon_claim(uuid, uuid) to service_role;
grant execute on function public.release_reward_coupon_for_order(uuid) to service_role;
grant execute on function public.consume_reward_coupon_for_order(uuid) to service_role;
