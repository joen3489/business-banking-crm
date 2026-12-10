/** `npm run demo`: builds a fresh demo database, then starts the server in demo mode on port 3000. */
import { mkdirSync, rmSync } from 'node:fs';
import { openDatabase } from '../db/connection.ts';
import { migrate } from '../db/migrate.ts';
import { seedDemo } from './seed.ts';

const DATABASE_PATH = 'data/demo.db';

mkdirSync('data', { recursive: true });
for (const suffix of ['', '-wal', '-shm']) {
  rmSync(`${DATABASE_PATH}${suffix}`, { force: true });
}
const db = openDatabase(DATABASE_PATH);
migrate(db);
const seed = seedDemo(db);
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.close();
console.log(`Demo data built: ${seed.companies.length} companies, ${seed.deals.length} deals.`);

process.env.CRM_AUTH_MODE = 'demo';
process.env.NODE_ENV = 'development';
process.env.CRM_DB_PATH = DATABASE_PATH;
process.env.CRM_PORT = '3000';
await import('../server.ts');
