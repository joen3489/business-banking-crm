import { isLocalOrigin, loadEntraConfig, resolveAuthMode } from './auth/actor.ts';
import { openDatabase } from './db/connection.ts';
import { migrate } from './db/migrate.ts';
import { createApp } from './http/app.ts';
import { loadMailKey } from './mail/seal.ts';
import { loadStaffDomains } from './mail/staff-domains.ts';
import { startMailSync } from './mail/sync-runner.ts';

const mode = resolveAuthMode(process.env);
if (mode === 'local') {
  console.warn(
    'WARNING: local auth mode is ON. Every request is a signed-in admin. Never expose this server.',
  );
}
const db = openDatabase(process.env.CRM_DB_PATH ?? 'data/crm.db');
migrate(db);
const port = Number(process.env.CRM_PORT ?? process.env.PORT ?? 4410);
const host = process.env.CRM_HOST ?? '127.0.0.1';
const entra = mode === 'entra' ? loadEntraConfig(process.env) : undefined;
const remoteOrigin = entra !== undefined && !isLocalOrigin(entra.publicOrigin);
const mailKeyRequired = process.env.NODE_ENV === 'production' || remoteOrigin;
const mailKey = mode === 'entra' ? loadMailKey(process.env, mailKeyRequired) : null;
const server = createApp(db, mode, { entra, mailKey });
const mailKey =
  mode === 'entra' ? loadMailKey(process.env, process.env.NODE_ENV === 'production') : null;
const staffDomains = mode === 'entra' ? loadStaffDomains(process.env) : [];
const server = createApp(db, mode, { entra, mailKey, staffDomains });
if (entra && mailKey && process.env.CRM_MAIL_SYNC === '1') {
  startMailSync(db, { entra, fetch, mailKey, staffDomains });
}
server.listen(port, host, () => {
  console.log(`CRM listening on http://${host}:${port} (auth: ${mode})`);
});
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
