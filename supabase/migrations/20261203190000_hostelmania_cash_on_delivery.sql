alter table public.orders
  alter column payment_status set default 'pending';

update public.orders
set payment_status = 'pending'
where payment_method = 'cod'
  and payment_status = 'not_required'
  and status in ('pending', 'in process', 'out for delivery');
