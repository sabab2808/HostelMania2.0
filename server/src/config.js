import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

dotenv.config({ path: path.join(projectRoot, '.env') });
const localCredentials = dotenv.config({ path: path.join(projectRoot, 'atlas-credentials.env') });
if (!process.env.MONGODB_URI?.trim() && localCredentials.parsed?.MONGODB_URI) {
  process.env.MONGODB_URI = localCredentials.parsed.MONGODB_URI;
}
