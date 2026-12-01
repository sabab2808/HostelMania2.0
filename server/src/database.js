import { getSupabaseAdmin } from '../supabase.js';

let connected = false;

export function databaseErrorCode(error) {
  return String(error?.code || error?.cause?.code || '');
}

export async function connectDatabase() {
  const client = getSupabaseAdmin();
  const [categoriesResult, usersResult] = await Promise.all([
    client.from('categories').select('id').limit(1),
    client.from('users').select('id').limit(1)
  ]);
  const error = categoriesResult.error || usersResult.error;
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
    console.error('Supabase database health check failed:', error.name, code);
    return false;
  }
}

export function isDatabaseReady() {
  return connected;
}

export async function disconnectDatabase() {
  connected = false;
}
