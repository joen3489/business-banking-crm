import { runBackup } from './backup.ts';

const databasePath = process.env.CRM_DB_PATH ?? 'data/crm.db';
const directory = process.argv[2] ?? process.env.CRM_BACKUP_DIR;
if (!directory) {
  console.error('usage: npm run backup -- <backup-directory>  (or set CRM_BACKUP_DIR)');
  process.exit(2);
}
try {
  const result = await runBackup(databasePath, directory);
  console.log(`backup ok: ${result.path}`);
  for (const name of result.removed) {
    console.log(`removed old copy: ${name}`);
  }
} catch (error) {
  console.error(`backup FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
