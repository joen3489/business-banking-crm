import { syncDemoFeeds } from './demo/hosted-sync.ts';
import { assertDemoDatabase, buildDemoDatabase } from './demo/build.ts';
import { demoRebuildOn, useDemoAccessCode } from './demo/hosted.ts';
import { isLocalOrigin, loadEntraConfig, resolveAuthMode } from './auth/actor.ts';
import { demoRuntime, demoSyncDeps } from './demo/runtime.ts';
import { openDatabase, scheduleOptimize } from './db/connection.ts';
import { migrate } from './db/migrate.ts';
import { ocrStartupLine } from './cards/ocr.ts';
import { sweepPhotos } from './cards/photo-store.ts';
import { assertTimeZone, configuredTimeZone } from './domain/time-zone.ts';
import { createApp } from './http/app.ts';
import { loadConceptConfig } from './intake/concept-signature.ts';
import { libraryScope } from './mail/consent.ts';
import { loadMailKey } from './mail/seal.ts';
import { loadStaffDomains } from './mail/staff-domains.ts';
import { startDigestRunner } from './digest/runner.ts';
import { startDailyPrune, startMailSync } from './mail/sync-runner.ts';
import {
  fingerprintSecretRequired,
  loadFingerprintSecret,
  useFingerprintSecret,
} from './domain/fingerprint.ts';
import { enrichmentStartupLine, loadEnrichmentRuntime, retentionOf } from './enrichment/config.ts';
import { demoEnrichmentRuntime } from './demo/enrichment.ts';
import { industryWeeklyOn, startIndustryRefresh } from './enrichment/industry.ts';
import { settleEnrichment } from './enrichment/call.ts';
import { sweepImportFiles } from './import/uploads.ts';
import { abandonStaleLookups } from './enrichment/lookup.ts';
import { sweepEnrichment } from './enrichment/sweep.ts';
import { loadTableauConfig } from './tableau/client.ts';
import { abandonStaleRuns, startTableauSchedule, tableauStartupLine } from './tableau/runner.ts';
import type { TableauRuntime } from './tableau/runner.ts';

assertTimeZone(configuredTimeZone());
libraryScope();
const mode = resolveAuthMode(process.env);
if (mode === 'local') {
  console.warn(
    'WARNING: local auth mode is ON. Every request is a signed-in admin. Never expose this server.',
  );
}
const databasePath = process.env.CRM_DB_PATH ?? 'data/crm.db';
if (mode === 'demo' && demoRebuildOn(process.env)) {
  const built = buildDemoDatabase(databasePath);
  console.log(`Demo data rebuilt: ${built.companies} companies, ${built.deals} deals.`);
}
useDemoAccessCode(mode === 'demo' ? process.env.CRM_DEMO_ACCESS_CODE : undefined);
const db = openDatabase(databasePath);
if (mode === 'demo') {
  assertDemoDatabase(db, databasePath);
}
migrate(db);
abandonStaleRuns(db);
abandonStaleLookups(db);
const port = Number(process.env.CRM_PORT ?? process.env.PORT ?? 4410);
const host = process.env.CRM_HOST ?? '127.0.0.1';
const demo = mode === 'demo';
const entra = mode === 'entra' ? loadEntraConfig(process.env) : undefined;
const remoteOrigin = entra !== undefined && !isLocalOrigin(entra.publicOrigin);
const mailKeyRequired = process.env.NODE_ENV === 'production' || remoteOrigin;
const mailKey = mode === 'entra' ? loadMailKey(process.env, mailKeyRequired) : null;
const staffDomains = mode === 'entra' ? loadStaffDomains(process.env) : [];
if (demo) {
  console.warn('DEMO MODE: anyone can sign in as a sample user. Fictional data only.');
}
const concept = loadConceptConfig(process.env) ?? undefined;
const tableauConfig = demo ? null : loadTableauConfig(process.env);
const secretRequired = fingerprintSecretRequired(process.env, {
  mode,
  remoteOrigin,
  tableauOn: tableauConfig !== null,
});
useFingerprintSecret(loadFingerprintSecret(demo ? {} : process.env, secretRequired));
const realTableau: TableauRuntime | undefined = tableauConfig
  ? { config: tableauConfig, fetch }
  : undefined;
const enrichment = demo ? demoEnrichmentRuntime() : loadEnrichmentRuntime(process.env);
const log = (line: string) => console.log(line);
log(enrichmentStartupLine(enrichment));
const server = createApp(db, mode, {
  entra,
  mailKey,
  staffDomains,
  concept,
  log,
  tableau: realTableau,
  enrichment,
});
const stopOptimize = scheduleOptimize(db);
const industryOn = industryWeeklyOn(process.env) && enrichment.providers.viq.client?.industry;
const stopIndustry = industryOn
  ? startIndustryRefresh(db, enrichment, demo ? 2_000 : 60_000)
  : () => Promise.resolve();
const stopPrune = startDailyPrune(db, [
  () => abandonStaleLookups(db, 10),
  () => sweepEnrichment(db, retentionOf(enrichment)),
  () => sweepImportFiles(db),
]);
sweepPhotos();
const photoSweep = setInterval(() => sweepPhotos(), 10 * 60 * 1000);
photoSweep.unref();
void ocrStartupLine().then(log);
let stopMailSync: () => Promise<void> = () => Promise.resolve();
if (entra && mailKey && process.env.CRM_MAIL_SYNC === '1') {
  stopMailSync = startMailSync(db, { entra, fetch, mailKey, staffDomains });
}
if (demo) {
  stopMailSync = startMailSync(db, demoSyncDeps(demoRuntime(db)));
}
// Digests are real email: never in demo mode, and only with sending on.
const stopDigests =
  entra && mailKey && process.env.CRM_MAIL_SYNC === '1' && process.env.CRM_MS_SEND === '1'
    ? startDigestRunner(db, { entra, fetch, mailKey, origin: entra.publicOrigin })
    : () => Promise.resolve();
const tableau = demo ? demoRuntime(db).tableau : realTableau;
void tableauStartupLine(tableau ?? null).then(log);
const stopTableau = tableau ? startTableauSchedule(db, tableau) : () => Promise.resolve();
if (demo && tableau && demoRebuildOn(process.env)) {
  // A hosted demo starts with its Tableau feeds synced once, so the figures show without an admin step.
  void syncDemoFeeds(db, tableau).catch((error: unknown) =>
    console.error('Demo Tableau sync failed', error instanceof Error ? error.name : 'unknown'),
  );
}
server.listen(port, host, () => {
  console.log(`CRM listening on http://${host}:${port} (auth: ${mode})`);
});

function closeServer(): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections();
  });
}

/** How long a shutdown waits for lookups and bulk runs to reach a safe point. */
const ENRICHMENT_SETTLE_MS = 10_000;
const SHUTDOWN_LIMIT_MS = ENRICHMENT_SETTLE_MS + 5_000;

/**
 * Stops the timers and the mail runner, lets in-flight lookups and bulk runs reach a safe point
 * (up to ten seconds), drains the server, then checkpoints the WAL and closes.
 */
async function shutDown(): Promise<void> {
  stopOptimize();
  stopPrune();
  clearInterval(photoSweep);
  await stopMailSync();
  await stopDigests();
  await stopTableau();
  await settleEnrichment(ENRICHMENT_SETTLE_MS);
  await stopIndustry();
  await closeServer();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  process.exit(0);
}

process.on('SIGTERM', () => {
  setTimeout(() => process.exit(1), SHUTDOWN_LIMIT_MS).unref();
  void shutDown();
});

// A promise nobody caught is logged by the error's name only: its text could quote a request.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason instanceof Error ? reason.name : 'unknown');
});
