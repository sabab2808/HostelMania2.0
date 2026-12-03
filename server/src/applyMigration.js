import './config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const migrationDirectory = path.join(projectRoot, 'supabase', 'migrations');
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

const files = (await fs.readdir(migrationDirectory))
  .filter(file => /^\d+_.+\.sql$/i.test(file))
  .sort((first, second) => first.localeCompare(second));
if (!files.length) {
  console.error(`No SQL migrations were found in ${migrationDirectory}.`);
  process.exit(1);
}

let response;
try {
  response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/migrations`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(120_000)
  });
} catch (error) {
  console.error(`Could not read Supabase migration history: ${error.message}`);
  process.exit(1);
}

if (!response.ok) {
  const detail = (await response.text()).slice(0, 1200);
  console.error(`Could not read Supabase migration history (HTTP ${response.status}). Ensure the token has database_migrations_read and database_migrations_write permissions.${detail ? ` ${detail}` : ''}`);
  process.exit(1);
}

const appliedMigrations = await response.json();
const appliedVersions = new Set(Array.isArray(appliedMigrations)
  ? appliedMigrations.map(migration => String(migration.version || ''))
  : []);
const appliedNames = new Set(Array.isArray(appliedMigrations)
  ? appliedMigrations.map(migration => String(migration.name || ''))
  : []);

for (const file of files) {
  const version = file.match(/^(\d+)_/)?.[1];
  if (!version) continue;
  const name = path.basename(file, '.sql');
  if (appliedVersions.has(version) || appliedNames.has(name)) {
    console.log(`Skipping already applied migration ${file}.`);
    continue;
  }

  const query = await fs.readFile(path.join(migrationDirectory, file), 'utf8');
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
    console.error(`Could not reach Supabase Management API while applying ${file}: ${error.message}`);
    process.exit(1);
  }

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1200);
    console.error(`Supabase rejected migration ${file} (HTTP ${response.status}).${detail ? ` ${detail}` : ''}`);
    process.exit(1);
  }

  console.log(`Applied migration ${file} to Supabase project ${projectRef}.`);
}
