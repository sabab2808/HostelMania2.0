import './config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const migrationPath = path.join(projectRoot, 'supabase', 'migrations', '20261201173000_hostelmania_schema.sql');
const accessToken = process.env.SUPABASE_ACCESS_TOKEN?.trim();
const supabaseUrl = process.env.SUPABASE_URL?.trim();

if (!accessToken) {
  console.error('Set SUPABASE_ACCESS_TOKEN in server/.env to a scoped Supabase token with database_migrations_write permission.');
  process.exit(1);
}

let projectRef;
try {
  const host = new URL(supabaseUrl).hostname;
  if (!host.endsWith('.supabase.co')) throw new Error('unexpected Supabase host');
  projectRef = host.slice(0, -'.supabase.co'.length);
  if (!/^[a-z0-9-]+$/.test(projectRef)) throw new Error('invalid project reference');
} catch {
  console.error('SUPABASE_URL must be a valid Supabase project URL ending in .supabase.co.');
  process.exit(1);
}

const query = await fs.readFile(migrationPath, 'utf8');
const name = path.basename(migrationPath, '.sql');
let response;
try {
  response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/migrations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ name, query }),
    signal: AbortSignal.timeout(120_000)
  });
} catch (error) {
  console.error(`Could not reach Supabase Management API: ${error.message}`);
  process.exit(1);
}

if (!response.ok) {
  const detail = (await response.text()).slice(0, 1200);
  console.error(`Supabase rejected migration ${name} (HTTP ${response.status}).${detail ? ` ${detail}` : ''}`);
  process.exit(1);
}

console.log(`Applied migration ${name} to Supabase project ${projectRef}.`);
