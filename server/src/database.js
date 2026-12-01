import { getSupabaseAdmin } from '../supabase.js';

let connected = false;

export const REQUIRED_TABLE_COLUMNS = Object.freeze([
  ['categories', 'id'],
  ['users', 'id'],
  ['restaurants', 'id'],
  ['dishes', 'id'],
  ['group_orders', 'id'],
  ['orders', 'id'],
  ['reviews', 'id'],
  ['promotions', 'id'],
  ['review_reports', 'id'],
  ['meal_bundles', 'id'],
  ['platform_settings', 'key'],
  ['restaurant_favorites', 'user_id'],
  ['shopping_carts', 'user_id']
]);

export function databaseErrorCode(error) {
  return String(error?.code || error?.cause?.code || '');
}

export function databaseErrorName(error) {
  const name = error?.name || error?.constructor?.name;
  return String(name && name !== 'Object' ? name : 'SupabaseError');
}

export async function connectDatabase(client = getSupabaseAdmin()) {
  const results = await Promise.all(REQUIRED_TABLE_COLUMNS.map(([table, column]) =>
    client.from(table).select(column).limit(1)
  ));
  const error = results.find(result => result.error)?.error;
  if (error) {
    connected = false;
    throw error;
  }
  connected = true;
  return true;
}

export async function checkDatabaseConnection() {
  try {
    await connectDatabase();
    return true;
  } catch (error) {
    connected = false;
    const code = databaseErrorCode(error);
    console.error('Supabase database health check failed:', databaseErrorName(error), code);
    return false;
  }
}

export function isDatabaseReady() {
  return connected;
}

export async function disconnectDatabase() {
  connected = false;
}
