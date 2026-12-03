import { getSupabaseAdmin } from '../supabase.js';

let connected = false;
let lastDatabaseIssue = '';
let healthCheckPromise;
let retryAfter = 0;
const retryDelayMs = 5000;

export const REQUIRED_TABLE_COLUMNS = Object.freeze([
  ['categories', 'id,name,created_at,updated_at'],
  ['users', 'id,username,first_name,last_name,email,phone,address,role,referral_code,referred_by,referral_reward_awarded,loyalty_points,welcome_discount_orders_used,is_super_admin,is_active,created_at,updated_at'],
  ['restaurants', 'id,owner_id,category_id,name,email,phone,website,opening_hours,closing_hours,opening_days,address,service_areas,pickup_points,minimum_order,delivery_fee,preparation_minutes,is_accepting_orders,verification_status,verification_note,image,is_active,is_published,created_at,updated_at'],
  ['dishes', 'id,restaurant_id,name,description,ingredients,allergens,dietary_tags,spice_level,modifier_groups,price,image,is_available,created_at,updated_at'],
  ['group_orders', 'id,owner_id,restaurant_id,invite_code,delivery_area,status,participants,expires_at,order_id,created_at,updated_at'],
  ['orders', 'id,user_id,restaurant_id,group_order_id,items,subtotal,total,delivery_fee,discount_amount,welcome_discount_amount,welcome_discount_order_number,welcome_discount_released,promotion_discount_amount,promotion_code,promotion_redemption_released,loyalty_points_redeemed,loyalty_points_earned,loyalty_points_awarded,loyalty_points_refunded,courier_id,courier_location,delivery_area,delivery_address,delivery_city,fulfillment_method,pickup_point,pickup_code,scheduled_for,estimated_ready_at,estimated_delivery_at,status,payment_method,payment_status,gateway_tran_id,gateway_val_id,paid_at,status_history,created_at,updated_at'],
  ['user_notifications', 'id,user_id,order_id,kind,title,message,read_at,created_at'],
  ['reviews', 'id,user_id,restaurant_id,order_id,rating,comment,created_at,updated_at'],
  ['promotions', 'id,restaurant_id,owner_id,code,discount_type,discount_value,minimum_order,starts_at,ends_at,max_redemptions,redemption_count,is_active,created_at,updated_at'],
  ['review_reports', 'id,review_id,reporter_id,reason,status,admin_note,created_at,updated_at'],
  ['meal_bundles', 'id,restaurant_id,owner_id,name,description,meals_included,price,validity_days,is_available,created_at,updated_at'],
  ['platform_settings', 'key,value,created_at,updated_at'],
  ['restaurant_favorites', 'user_id,restaurant_id,created_at'],
  ['shopping_carts', 'user_id,restaurant_id,service_area,items,updated_at']
]);

export const REQUIRED_READ_ONLY_RPCS = Object.freeze([
  ['get_restaurant_review_summaries', { p_restaurant_ids: [] }],
  ['get_admin_dashboard_stats', {}]
]);

export function databaseErrorCode(error) {
  return String(error?.code || error?.cause?.code || '');
}

export function databaseErrorName(error) {
  const name = error?.name || error?.constructor?.name;
  return String(name && name !== 'Object' ? name : 'SupabaseError');
}

export function databaseIssue(error) {
  const code = databaseErrorCode(error).toUpperCase();
  const message = String(error?.message || '').toLowerCase();
  if (['PGRST202', 'PGRST204', 'PGRST205', '42703', '42P01'].includes(code)) return 'schema_not_ready';
  if (code === '401' || code === '403' || code === 'PGRST301') return 'credentials_rejected';
  if (message.includes('set supabase_url')) return 'configuration_missing';
  if (/fetch failed|econn|enotfound|etimedout|eacces/.test(message)) return 'database_unreachable';
  return 'database_query_failed';
}

export function getLastDatabaseIssue() {
  return lastDatabaseIssue;
}

export async function connectDatabase(client = getSupabaseAdmin()) {
  const results = await Promise.all([
    ...REQUIRED_TABLE_COLUMNS.map(([table, columns]) => client.from(table).select(columns).limit(1)),
    ...REQUIRED_READ_ONLY_RPCS.map(([functionName, args]) => client.rpc(functionName, args))
  ]);
  const error = results.find(result => result.error)?.error;
  if (error) {
    connected = false;
    lastDatabaseIssue = databaseIssue(error);
    throw error;
  }
  connected = true;
  lastDatabaseIssue = '';
  return true;
}

export async function checkDatabaseConnection() {
  if (healthCheckPromise) return healthCheckPromise;
  if (!connected && Date.now() < retryAfter) return false;

  healthCheckPromise = (async () => {
    try {
      await connectDatabase();
      retryAfter = 0;
      return true;
    } catch (error) {
      connected = false;
      lastDatabaseIssue = databaseIssue(error);
      retryAfter = Date.now() + retryDelayMs;
      const code = databaseErrorCode(error);
      console.error('Supabase database health check failed:', databaseErrorName(error), code);
      return false;
    }
  })();

  try {
    return await healthCheckPromise;
  } finally {
    healthCheckPromise = undefined;
  }
}

export function isDatabaseReady() {
  return connected;
}

export async function disconnectDatabase() {
  connected = false;
  lastDatabaseIssue = '';
  retryAfter = 0;
}
