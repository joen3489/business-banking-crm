/** `npm run demo`: builds a fresh demo database, then starts the server in demo mode on port 3000. */
import { buildDemoDatabase } from './build.ts';

const DATABASE_PATH = 'data/demo.db';

const built = await buildDemoDatabase(DATABASE_PATH);
console.log(`Demo data built: ${built.companies} companies, ${built.deals} deals.`);

process.env.CRM_AUTH_MODE = 'demo';
process.env.NODE_ENV = 'development';
process.env.CRM_DB_PATH = DATABASE_PATH;
process.env.CRM_PORT = '3000';
await import('../server.ts');
