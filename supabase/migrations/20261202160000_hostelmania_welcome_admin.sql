alter table public.users
  add column if not exists welcome_discount_orders_used integer not null default 0
    check (welcome_discount_orders_used between 0 and 3),
  add column if not exists is_super_admin boolean not null default false;

alter table public.orders
  add column if not exists welcome_discount_amount numeric(10,2) not null default 0
    check (welcome_discount_amount >= 0),
  add column if not exists welcome_discount_order_number integer
    check (welcome_discount_order_number between 1 and 3),
  add column if not exists welcome_discount_released boolean not null default false;

update public.users
set role = 'student', is_super_admin = false
where role = 'admin' and lower(email) <> 'sadmansabab2808@gmail.com';

update public.users
set role = 'admin', is_super_admin = true
where lower(email) = 'sadmansabab2808@gmail.com';

-- Only accounts created after the offer launches receive the three-order offer.
update public.users
set welcome_discount_orders_used = 3
where created_at < timestamptz '2026-12-02 16:00:00+00';

create or replace function public.claim_welcome_discount_order(p_user_id uuid)
returns integer
language sql
security invoker
set search_path = public
as $$
  update public.users
  set welcome_discount_orders_used = welcome_discount_orders_used + 1,
      updated_at = now()
  where id = p_user_id and welcome_discount_orders_used < 3
  returning welcome_discount_orders_used;
$$;

create or replace function public.release_welcome_discount_order(p_user_id uuid)
returns boolean
language sql
security invoker
set search_path = public
as $$
  with released as (
    update public.users
    set welcome_discount_orders_used = welcome_discount_orders_used - 1,
        updated_at = now()
    where id = p_user_id and welcome_discount_orders_used > 0
    returning id
  )
  select exists(select 1 from released);
$$;

revoke all on function public.claim_welcome_discount_order(uuid) from public, anon, authenticated;
revoke all on function public.release_welcome_discount_order(uuid) from public, anon, authenticated;
grant execute on function public.claim_welcome_discount_order(uuid) to service_role;
grant execute on function public.release_welcome_discount_order(uuid) to service_role;
