import { createClient } from '@supabase/supabase-js';

let adminClient;

function readConfig() {
  const url = process.env.SUPABASE_URL?.trim();
  const publishableKey = (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
  const secretKey = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !publishableKey || !secretKey) {
    throw new Error('Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY in the backend environment.');
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('SUPABASE_URL must be a valid URL.');
  }
  if (parsedUrl.protocol !== 'https:' && process.env.NODE_ENV === 'production') {
    throw new Error('SUPABASE_URL must use HTTPS in production.');
  }
  return { url: parsedUrl.origin, publishableKey, secretKey };
}

function clientOptions() {
  return {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false
    }
  };
}

export function getSupabaseAdmin() {
  if (!adminClient) {
    const { url, secretKey } = readConfig();
    adminClient = createClient(url, secretKey, clientOptions());
  }
  return adminClient;
}

export function createSupabaseAuthClient() {
  const { url, publishableKey } = readConfig();
  return createClient(url, publishableKey, clientOptions());
}

export function resetSupabaseClientsForTests() {
  adminClient = undefined;
}
