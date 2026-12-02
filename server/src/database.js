import { getSupabaseAdmin } from '../supabase.js';

let connected = false;
let lastDatabaseIssue = '';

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

export function databaseIssue(error) {
  const code = databaseErrorCode(error).toUpperCase();
  const message = String(error?.message || '').toLowerCase();
  if (code === 'PGRST205' || code === '42P01') return 'schema_not_ready';
  if (code === '401' || code === '403' || code === 'PGRST301') return 'credentials_rejected';
  if (message.includes('set supabase_url')) return 'configuration_missing';
  if (/fetch failed|econn|enotfound|etimedout|eacces/.test(message)) return 'database_unreachable';
  return 'database_query_failed';
}

export function getLastDatabaseIssue() {
  return lastDatabaseIssue;
}

export async function connectDatabase(client = getSupabaseAdmin()) {
  const results = await Promise.all(REQUIRED_TABLE_COLUMNS.map(([table, column]) =>
    client.from(table).select(column).limit(1)
  ));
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
  try {
    await connectDatabase();
    return true;
  } catch (error) {
    connected = false;
    lastDatabaseIssue = databaseIssue(error);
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
  lastDatabaseIssue = '';
}
