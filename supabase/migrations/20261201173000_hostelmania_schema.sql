create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  first_name text not null,
  last_name text not null,
  email text not null,
  phone text not null default '',
  address text not null default '',
  role text not null default 'student' check (role in ('student', 'customer', 'restaurant_owner', 'admin', 'courier')),
  referral_code text,
  referred_by uuid references public.users(id) on delete set null,
  referral_reward_awarded boolean not null default false,
  loyalty_points integer not null default 0 check (loyalty_points >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists users_username_lower_key on public.users (lower(username));
create unique index if not exists users_email_lower_key on public.users (lower(email));
create unique index if not exists users_referral_code_key on public.users (referral_code) where referral_code is not null;
create index if not exists users_referred_by_idx on public.users (referred_by);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.restaurants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references public.users(id) on delete set null,
  category_id uuid not null references public.categories(id) on delete restrict,
  name text not null,
  email text not null default '',
  phone text not null default '',
  website text not null default '',
  opening_hours text not null default '',
  closing_hours text not null default '',
  opening_days text not null default '',
  address text not null,
  service_areas text[] not null default '{}',
  pickup_points text[] not null default '{}',
  minimum_order numeric(10,2) not null default 0 check (minimum_order >= 0),
  delivery_fee numeric(10,2) not null default 0 check (delivery_fee >= 0),
  preparation_minutes integer not null default 30 check (preparation_minutes between 5 and 240),
  is_accepting_orders boolean not null default true,
  verification_status text not null default 'approved' check (verification_status in ('pending', 'approved', 'rejected')),
  verification_note text not null default '',
  image text not null default '',
  is_active boolean not null default true,
  is_published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists restaurants_owner_visibility_idx on public.restaurants (owner_id, is_active, is_published);
create index if not exists restaurants_verification_visibility_idx on public.restaurants (verification_status, is_published);

create table if not exists public.dishes (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  name text not null,
  description text not null default '',
  ingredients text[] not null default '{}',
  allergens text[] not null default '{}',
  dietary_tags text[] not null default '{}',
  spice_level text not null default 'none' check (spice_level in ('none', 'mild', 'medium', 'hot')),
  modifier_groups jsonb not null default '[]'::jsonb check (jsonb_typeof(modifier_groups) = 'array'),
  price numeric(10,2) not null check (price >= 0),
  image text not null default '',
  is_available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists dishes_restaurant_availability_idx on public.dishes (restaurant_id, is_available);

create table if not exists public.group_orders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.users(id) on delete restrict,
  restaurant_id uuid not null references public.restaurants(id) on delete restrict,
  invite_code text not null unique,
  delivery_area text not null default '',
  status text not null default 'open' check (status in ('open', 'checking_out', 'checked_out', 'expired')),
  participants jsonb not null default '[]'::jsonb check (jsonb_typeof(participants) = 'array'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists group_orders_owner_status_idx on public.group_orders (owner_id, status, expires_at);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete restrict,
  restaurant_id uuid not null references public.restaurants(id) on delete restrict,
  group_order_id uuid references public.group_orders(id) on delete set null,
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) > 0),
  subtotal numeric(10,2) not null default 0 check (subtotal >= 0),
  total numeric(10,2) not null check (total >= 0),
  delivery_fee numeric(10,2) not null default 0 check (delivery_fee >= 0),
  discount_amount numeric(10,2) not null default 0 check (discount_amount >= 0),
  promotion_discount_amount numeric(10,2) not null default 0 check (promotion_discount_amount >= 0),
  promotion_code text not null default '',
  promotion_redemption_released boolean not null default false,
  loyalty_points_redeemed integer not null default 0 check (loyalty_points_redeemed >= 0),
  loyalty_points_earned integer not null default 0 check (loyalty_points_earned >= 0),
  loyalty_points_awarded boolean not null default false,
  loyalty_points_refunded boolean not null default false,
  courier_id uuid references public.users(id) on delete set null,
  courier_location jsonb,
  delivery_area text not null default '',
  delivery_address text not null,
  delivery_city text not null default '',
  fulfillment_method text not null default 'delivery' check (fulfillment_method in ('delivery', 'pickup')),
  pickup_point text not null default '',
  scheduled_for timestamptz,
  estimated_ready_at timestamptz,
  estimated_delivery_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'in process', 'out for delivery', 'closed', 'rejected')),
  payment_method text not null default 'cod' check (payment_method in ('cod', 'sslcommerz')),
  payment_status text not null default 'not_required' check (payment_status in ('not_required', 'pending', 'paid', 'failed', 'cancelled')),
  gateway_tran_id text unique,
  gateway_val_id text,
  paid_at timestamptz,
  status_history jsonb not null default '[]'::jsonb check (jsonb_typeof(status_history) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.group_orders
  add column if not exists order_id uuid references public.orders(id) on delete set null;

create index if not exists orders_user_created_idx on public.orders (user_id, created_at desc);
create index if not exists orders_status_created_idx on public.orders (status, created_at desc);
create index if not exists orders_restaurant_created_idx on public.orders (restaurant_id, created_at desc);

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete restrict,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  order_id uuid not null unique references public.orders(id) on delete restrict,
  rating integer not null check (rating between 1 and 5),
  comment text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists reviews_restaurant_created_idx on public.reviews (restaurant_id, created_at desc);

create table if not exists public.promotions (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  owner_id uuid not null references public.users(id) on delete restrict,
  code text not null,
  discount_type text not null check (discount_type in ('percentage', 'fixed')),
  discount_value numeric(10,2) not null check (discount_value > 0),
  minimum_order numeric(10,2) not null default 0 check (minimum_order >= 0),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  max_redemptions integer check (max_redemptions is null or max_redemptions > 0),
  redemption_count integer not null default 0 check (redemption_count >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, code),
  check (ends_at > starts_at),
  check (discount_type <> 'percentage' or discount_value <= 100)
);

create index if not exists promotions_code_active_dates_idx on public.promotions (code, is_active, starts_at, ends_at);

create table if not exists public.review_reports (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews(id) on delete cascade,
  reporter_id uuid not null references public.users(id) on delete restrict,
  reason text not null,
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  admin_note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (review_id, reporter_id)
);

create index if not exists review_reports_status_created_idx on public.review_reports (status, created_at desc);

create table if not exists public.meal_bundles (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  owner_id uuid not null references public.users(id) on delete restrict,
  name text not null,
  description text not null default '',
  meals_included integer not null check (meals_included between 2 and 90),
  price numeric(10,2) not null check (price >= 0),
  validity_days integer not null check (validity_days between 1 and 365),
  is_available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists meal_bundles_restaurant_available_idx on public.meal_bundles (restaurant_id, is_available);

create table if not exists public.platform_settings (
  key text primary key,
  value numeric not null check (value >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.restaurant_favorites (
  user_id uuid not null references public.users(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, restaurant_id)
);

create table if not exists public.shopping_carts (
  user_id uuid primary key references public.users(id) on delete cascade,
  restaurant_id uuid references public.restaurants(id) on delete set null,
  service_area text not null default '' check (char_length(service_area) <= 80),
  items jsonb not null default '[]'::jsonb
    check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 100),
  updated_at timestamptz not null default now()
);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'users', 'categories', 'restaurants', 'dishes', 'group_orders',
    'orders', 'reviews', 'promotions', 'review_reports', 'meal_bundles',
    'platform_settings', 'shopping_carts'
  ] loop
    execute format('drop trigger if exists set_updated_at on public.%I', v_table);
    execute format(
      'create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()',
      v_table
    );
  end loop;
end;
$$;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.users (
    id, username, first_name, last_name, email, phone, address,
    role, referral_code, referred_by
  ) values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'username', split_part(new.email, '@', 1)),
    coalesce(new.raw_user_meta_data ->> 'firstName', ''),
    coalesce(new.raw_user_meta_data ->> 'lastName', ''),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'phone', ''),
    coalesce(new.raw_user_meta_data ->> 'address', ''),
    'student',
    null,
    null
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_hostelmania on auth.users;
create trigger on_auth_user_created_hostelmania
  after insert on auth.users
  for each row execute procedure public.handle_new_auth_user();

create or replace function public.claim_promotion(p_promotion_id uuid)
returns setof public.promotions
language sql
security invoker
set search_path = ''
as $$
  update public.promotions
  set redemption_count = redemption_count + 1,
      updated_at = now()
  where id = p_promotion_id
    and is_active
    and starts_at <= now()
    and ends_at > now()
    and (max_redemptions is null or redemption_count < max_redemptions)
  returning *;
$$;

create or replace function public.release_promotion_redemption(p_promotion_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.promotions
  set redemption_count = redemption_count - 1,
      updated_at = now()
  where id = p_promotion_id
    and redemption_count > 0;
  return found;
end;
$$;

create or replace function public.adjust_user_loyalty_points(p_user_id uuid, p_delta integer)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_delta is null then
    return false;
  end if;
  update public.users
  set loyalty_points = loyalty_points + p_delta,
      updated_at = now()
  where id = p_user_id
    and loyalty_points + p_delta >= 0;
  return found;
end;
$$;

create or replace function public.get_restaurant_review_summaries(p_restaurant_ids uuid[])
returns table (restaurant_id uuid, average_rating numeric, review_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.restaurant_id, avg(r.rating)::numeric, count(*)
  from public.reviews r
  where r.restaurant_id = any(p_restaurant_ids)
  group by r.restaurant_id;
$$;

create or replace function public.add_group_order_item(
  p_group_id uuid,
  p_user_id uuid,
  p_dish_id uuid,
  p_dish_name text,
  p_unit_price numeric,
  p_quantity integer
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_group public.group_orders%rowtype;
  v_participants jsonb;
  v_items jsonb;
  v_participant_index integer;
  v_item_index integer;
  v_existing_quantity integer;
  v_ordinality bigint;
begin
  if p_quantity < 1 or p_quantity > 50 then
    raise exception 'Invalid group-order item quantity';
  end if;

  select * into v_group
  from public.group_orders
  where id = p_group_id
  for update;

  if not found or v_group.status <> 'open' or v_group.expires_at <= now() then
    return null;
  end if;

  if not exists (
    select 1
    from public.dishes d
    where d.id = p_dish_id
      and d.restaurant_id = v_group.restaurant_id
      and d.is_available
  ) then
    return -2;
  end if;

  v_participants := coalesce(v_group.participants, '[]'::jsonb);
  select (entry.ordinality - 1)::integer into v_participant_index
  from jsonb_array_elements(v_participants) with ordinality as entry(value, ordinality)
  where entry.value ->> 'user' = p_user_id::text
  limit 1;

  if v_participant_index is null then
    v_participants := v_participants || jsonb_build_array(jsonb_build_object(
      'user', p_user_id,
      'items', jsonb_build_array(jsonb_build_object(
        'dish', p_dish_id,
        'name', p_dish_name,
        'unitPrice', p_unit_price,
        'quantity', p_quantity
      ))
    ));
  else
    v_items := v_participants -> v_participant_index -> 'items';
    v_item_index := null;
    v_existing_quantity := 0;
    for v_ordinality in
      select entry.ordinality
      from jsonb_array_elements(v_items) with ordinality as entry(value, ordinality)
      where entry.value ->> 'dish' = p_dish_id::text
    loop
      v_item_index := (v_ordinality - 1)::integer;
      v_existing_quantity := (v_items -> v_item_index ->> 'quantity')::integer;
      exit;
    end loop;

    if v_item_index is not null then
      if v_existing_quantity + p_quantity > 50 then
        return -1;
      end if;
      v_items := jsonb_set(
        v_items,
        array[v_item_index::text, 'quantity'],
        to_jsonb(v_existing_quantity + p_quantity),
        false
      );
    else
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'dish', p_dish_id,
        'name', p_dish_name,
        'unitPrice', p_unit_price,
        'quantity', p_quantity
      ));
    end if;

    v_participants := jsonb_set(
      v_participants,
      array[v_participant_index::text, 'items'],
      v_items,
      false
    );
  end if;

  update public.group_orders
  set participants = v_participants, updated_at = now()
  where id = p_group_id;

  return jsonb_array_length(v_participants);
end;
$$;

create or replace function public.get_admin_dashboard_stats()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'restaurants', (select count(*) from public.restaurants),
    'dishes', (select count(*) from public.dishes),
    'customers', (select count(*) from public.users where role in ('student', 'customer')),
    'owners', (select count(*) from public.users where role = 'restaurant_owner'),
    'orders', (select count(*) from public.orders),
    'revenue', (select coalesce(sum(total), 0) from public.orders where status = 'closed'),
    'pendingVerification', (select count(*) from public.restaurants where owner_id is not null and verification_status = 'pending'),
    'openReports', (select count(*) from public.review_reports where status = 'open')
  );
$$;

alter table public.users enable row level security;
alter table public.categories enable row level security;
alter table public.restaurants enable row level security;
alter table public.dishes enable row level security;
alter table public.group_orders enable row level security;
alter table public.orders enable row level security;
alter table public.reviews enable row level security;
alter table public.promotions enable row level security;
alter table public.review_reports enable row level security;
alter table public.meal_bundles enable row level security;
alter table public.platform_settings enable row level security;
alter table public.restaurant_favorites enable row level security;
alter table public.shopping_carts enable row level security;

revoke all on public.users, public.categories, public.restaurants, public.dishes,
  public.group_orders, public.orders, public.reviews, public.promotions,
  public.review_reports, public.meal_bundles, public.platform_settings,
  public.restaurant_favorites, public.shopping_carts from anon, authenticated;

grant all on public.users, public.categories, public.restaurants, public.dishes,
  public.group_orders, public.orders, public.reviews, public.promotions,
  public.review_reports, public.meal_bundles, public.platform_settings,
  public.restaurant_favorites, public.shopping_carts to service_role;

revoke all on function public.claim_promotion(uuid) from public, anon, authenticated;
revoke all on function public.release_promotion_redemption(uuid) from public, anon, authenticated;
revoke all on function public.adjust_user_loyalty_points(uuid, integer) from public, anon, authenticated;
revoke all on function public.get_restaurant_review_summaries(uuid[]) from public, anon, authenticated;
revoke all on function public.add_group_order_item(uuid, uuid, uuid, text, numeric, integer) from public, anon, authenticated;
revoke all on function public.get_admin_dashboard_stats() from public, anon, authenticated;
grant execute on function public.claim_promotion(uuid) to service_role;
grant execute on function public.release_promotion_redemption(uuid) to service_role;
grant execute on function public.adjust_user_loyalty_points(uuid, integer) to service_role;
grant execute on function public.get_restaurant_review_summaries(uuid[]) to service_role;
grant execute on function public.add_group_order_item(uuid, uuid, uuid, text, numeric, integer) to service_role;
grant execute on function public.get_admin_dashboard_stats() to service_role;
revoke all on function public.set_updated_at() from public, anon, authenticated;
