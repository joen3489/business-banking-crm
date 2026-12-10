/** Email the CRM sent and logged itself, as opposed to mail the Outlook sync logged. */
export const CRM_SENT_COLUMN = `EXISTS (SELECT 1 FROM audit_log g WHERE g.record_type = 'activity'
  AND g.record_id = a.id AND g.command = 'email.logSent') AS crm_sent`;

/** Where a logged activity came from, in words; empty for plain manual entries. */
export function sourceLabel(row: {
  kind: string;
  origin: string;
  crm_sent: number;
}): string | null {
  if (row.kind === 'email' && row.crm_sent) {
    return 'Sent from the CRM';
  }
  if (row.origin !== 'outlook') {
    return null;
  }
  return row.kind === 'meeting' ? 'From Outlook calendar' : 'Logged from Outlook';
}
