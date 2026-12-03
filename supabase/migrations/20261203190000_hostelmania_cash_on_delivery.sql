alter table public.orders
  alter column payment_status set default 'pending';

update public.orders
set payment_status = 'pending'
where payment_method = 'cod'
  and payment_status = 'not_required'
  and status in ('pending', 'in process', 'out for delivery');

alter table public.orders
  add column if not exists pickup_code text;

create unique index if not exists orders_pickup_code_unique
  on public.orders (pickup_code)
  where pickup_code is not null;

alter table public.orders
  drop constraint if exists orders_status_check;

alter table public.orders
  add constraint orders_status_check
  check (status in ('pending', 'in process', 'out for delivery', 'ready for pickup', 'closed', 'rejected'));

update public.orders
set pickup_code = upper(substr(md5(gen_random_uuid()::text), 1, 10))
where fulfillment_method = 'pickup'
  and pickup_code is null;

update public.orders
set status = 'ready for pickup',
    status_history = status_history || jsonb_build_array(jsonb_build_object(
      'status', 'ready for pickup',
      'note', 'Pickup order moved to the ready-for-collection workflow.',
      'changedAt', now()
    ))
where fulfillment_method = 'pickup'
  and status = 'out for delivery';
