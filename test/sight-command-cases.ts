import { randomUUID } from 'node:crypto';
import { run } from './helpers.ts';
import type { World } from './sight-world.ts';

/** What a command is asked to do to East's record: its input, and the version a form would send. */
export type Attack = {
  input: Record<string, unknown>;
  version?: number;
  /** The status a hidden record gets when it is only referred to (a missing one gets the same). */
  status?: number;
  /** The input cannot succeed even for East's own people (no mail message in the world). */
  noControl?: boolean;
};
export type Extras = { stageId: string; sourceId: string };
type Make = (world: World, extras: Extras) => Attack;

const TERMS = { product: 'term_loan', originalAmountCents: 100_000, status: 'booked' };
const TICKLER = { kind: 'rent_roll', frequency: 'annual', nextDueOn: '2027-03-31' };
const FOLDER = { driveId: 'd', itemId: 'i', name: 'n', webUrl: 'https://example.sharepoint.com/x' };

/** A stage and a referral source that exist, so a refusal can only be about East's record. */
export function extrasOf(world: World): Extras {
  const stage = world.db
    .prepare(
      `SELECT s.id FROM pipeline_stages s JOIN deals d ON d.pipeline_id = s.pipeline_id
       WHERE d.id = ? AND s.id <> d.stage_id AND s.kind = 'open' ORDER BY s.position`,
    )
    .get(world.work.east.deal) as { id: string };
  const source = run(world.db, world.actors.northBanker, 'referralSource.create', {
    kind: 'cpa',
    name: 'Lee CPA',
  });
  return { stageId: stage.id, sourceId: source.id };
}

const east = (world: World) => world.work.east;

/** Every command that names or reaches one team's work, aimed at East's records. */
export const SCOPED_COMMANDS: Record<string, Make> = {
  'deal.setPromise': (w) => ({
    input: { id: east(w).deal, expectedDepositsCents: 25_000_000, expectedTreasury: [] },
    version: 1,
  }),
  'referralOut.setReceiver': (w) => ({
    input: { id: east(w).deal, referredTo: 'Jane Doe' },
    version: 1,
    noControl: true,
  }),
  'dealRequest.add': (w) => ({ input: { dealId: east(w).deal, labels: ['Rent roll'] } }),
  'dealRequest.receive': (w) => ({
    input: { id: east(w).request, receivedOn: '2026-12-01' },
    version: 1,
  }),
  'dealRequest.waive': (w) => ({ input: { id: east(w).request }, version: 1 }),
  'dealRequest.reopen': (w) => ({ input: { id: east(w).request }, version: 1, noControl: true }),
  'dealRequest.remove': (w) => ({ input: { id: east(w).request }, version: 1 }),
  'activity.notify': (w) => ({
    input: { activityId: east(w).activity, userIds: [w.actors.eastManager.id] },
  }),
  'favorite.add': (w) => ({ input: { recordType: 'deal', recordId: east(w).deal } }),
  'deal.update': (w) => ({
    input: { id: east(w).deal, name: 'x', product: 'term_loan' },
    version: 1,
  }),
  'deal.setOwner': (w) => ({
    input: { id: east(w).deal, ownerId: w.actors.northBanker.id },
    version: 1,
  }),
  'deal.setForecast': (w) => ({
    input: { id: east(w).deal, forecastCategory: 'commit' },
    version: 1,
  }),
  'deal.move': (w, x) => ({ input: { id: east(w).deal, stageId: x.stageId }, version: 1 }),
  'deal.win': (w) => ({ input: { id: east(w).deal }, version: 1 }),
  'deal.lose': (w) => ({ input: { id: east(w).deal, lostReason: 'withdrew' }, version: 1 }),
  'deal.reopen': (w, x) => ({ input: { id: east(w).deal, stageId: x.stageId }, version: 1 }),
  'deal.setPrimaryContact': (w) => ({
    input: { id: east(w).deal, contactId: w.contactId },
    version: 1,
  }),
  'deal.setReferral': (w, x) => ({
    input: { id: east(w).deal, referralSourceId: x.sourceId },
    version: 1,
  }),
  'dealContact.add': (w) => ({
    input: { dealId: east(w).deal, contactId: w.otherContactId, role: 'guarantor' },
  }),
  'dealContact.remove': (w) => ({
    input: { dealId: east(w).deal, contactId: w.contactId, role: 'guarantor' },
  }),
  'dealContact.addNew': (w) => ({
    input: { dealId: east(w).deal, firstName: 'Sam', lastName: 'Visitor' },
  }),
  'meeting.afterSave': (w) => ({ input: { dealId: east(w).deal, notes: 'x' } }),
  'activity.log': (w) => ({ input: { kind: 'note', subject: 'x', dealId: east(w).deal } }),
  'activity.update': (w) => ({ input: { id: east(w).activity, subject: 'x' }, version: 1 }),
  'activity.link': (w) => ({ input: { id: east(w).activity, contactId: w.otherContactId } }),
  'activity.unlink': (w) => ({
    input: { id: east(w).activity, linkId: east(w).activityLink },
  }),
  'activity.hide': (w) => ({ input: { id: east(w).activity, reason: 'x' }, version: 1 }),
  'activity.unhide': (w) => ({ input: { id: east(w).activity }, version: 1 }),
  'task.create': (w) => ({ input: { title: 'x', dealId: east(w).deal } }),
  'task.update': (w) => ({
    input: { id: east(w).task, title: 'x', type: 'call', priority: 'low' },
    version: 1,
  }),
  'task.complete': (w) => ({ input: { id: east(w).task }, version: 1 }),
  'task.reopen': (w) => ({ input: { id: east(w).task }, version: 1 }),
  'task.snooze': (w) => ({ input: { id: east(w).task, until: 'tomorrow' }, version: 1 }),
  'task.cancel': (w) => ({ input: { id: east(w).task }, version: 1 }),
  'task.reassign': (w) => ({
    input: { id: east(w).task, ownerId: w.actors.northBanker.id },
    version: 1,
  }),
  'loan.create': (w) => ({
    input: { dealId: east(w).deal, loanNumber: 'NEW-1', ...TERMS },
    status: 400,
  }),
  'loan.bookFromDeal': (w) => ({ input: { dealId: east(w).deal, status: 'booked' } }),
  'loan.update': (w) => ({ input: { id: east(w).loan, ...TERMS }, version: 1 }),
  'loan.updateBalance': (w) => ({
    input: { id: east(w).loan, currentBalanceCents: 1, balanceAsOf: '2026-12-01' },
    version: 1,
  }),
  'loan.close': (w) => ({
    input: { id: east(w).loan, status: 'paid_off', closedOn: '2026-12-01' },
    version: 1,
  }),
  'loan.linkBorrower': (w) => ({
    input: { id: east(w).loan, borrowerCompanyId: w.companyId },
    version: 1,
  }),
  'loanGuarantor.add': (w) => ({
    input: { loanId: east(w).loan, contactId: w.otherContactId, guarantee: 'unlimited' },
  }),
  'loanGuarantor.remove': (w) => ({ input: { id: east(w).guarantor }, version: 1 }),
  'loanTickler.add': (w) => ({ input: { loanId: east(w).loan, ...TICKLER } }),
  'loanTickler.update': (w) => ({ input: { id: east(w).tickler, ...TICKLER }, version: 1 }),
  'loanTickler.receive': (w) => ({
    input: { id: east(w).tickler, receivedOn: '2026-12-01' },
    version: 1,
  }),
  'loanTickler.remove': (w) => ({ input: { id: east(w).tickler }, version: 1 }),
  'customValue.set': (w) => ({
    input: { fieldId: w.fieldId, recordId: east(w).deal, value: 'x' },
    version: 1,
  }),
  'customValue.setMany': (w) => ({
    input: {
      object: 'deal',
      recordId: east(w).deal,
      values: [{ fieldId: w.fieldId, value: 'x' }],
    },
  }),
  'recordFolder.link': (w) => ({
    input: { object: 'deal', recordId: east(w).deal, ...FOLDER },
  }),
  'recordFolder.create': (w) => ({
    input: { object: 'deal', recordId: east(w).deal, ...FOLDER },
  }),
  'recordFolder.unlink': (w) => ({ input: { id: east(w).folder }, version: 1 }),
  'recordFolder.share': (w) => ({ input: { id: east(w).folder } }),
  'recordFolder.copyStart': (w) => ({
    input: { id: east(w).folder, monitorUrl: 'https://graph.microsoft.com/m' },
  }),
  'recordFolder.copyFinish': (w) => ({ input: { id: east(w).folder, ...FOLDER }, version: 1 }),
  'fileActivity.log': (w) => ({
    input: { object: 'deal', recordId: east(w).deal, action: 'uploaded', fileName: 'x.pdf' },
  }),
  'email.logSent': (w) => ({
    input: {
      object: 'deal',
      recordId: east(w).deal,
      to: ['shared.person@example.test'],
      subject: 'x',
      body: 'x',
      internetMessageId: `<${randomUUID()}@x>`,
    },
  }),
  'prospectList.rename': (w) => ({ input: { id: east(w).list, name: 'x' }, version: 1 }),
  'prospectList.archive': (w) => ({ input: { id: east(w).list }, version: 1 }),
  'prospectList.restore': (w) => ({ input: { id: east(w).list }, version: 1 }),
  'prospectEntry.add': (w) => ({
    input: { listId: east(w).list, contactIds: [w.otherContactId] },
  }),
  'prospectEntry.setStatus': (w) => ({
    input: { id: east(w).entry, status: 'contacted' },
    version: 1,
  }),
  'prospectEntry.setFollowUp': (w) => ({
    input: { id: east(w).entry, date: '2030-01-01' },
    version: 1,
  }),
  'prospectEntry.note': (w) => ({ input: { id: east(w).entry, note: 'x' }, version: 1 }),
  'prospectEntry.remove': (w) => ({ input: { id: east(w).entry }, version: 1 }),
  'prospectEntry.addContact': (w) => ({
    input: { id: east(w).entry, firstName: 'A', lastName: 'B' },
    version: 1,
  }),
  'sequence.update': (w) => ({ input: { id: east(w).sequence, name: 'x' }, version: 1 }),
  'sequence.archive': (w) => ({ input: { id: east(w).sequence }, version: 1 }),
  'sequence.restore': (w) => ({ input: { id: east(w).sequence }, version: 1 }),
  'sequenceStep.add': (w) => ({
    input: { sequenceId: east(w).sequence, templateId: w.templateId, delayBusinessDays: 1 },
  }),
  'sequenceStep.update': (w) => ({
    input: {
      id: east(w).step,
      templateId: w.templateId,
      delayBusinessDays: 1,
      stopOnReply: true,
    },
    version: 1,
  }),
  'sequenceStep.move': (w) => ({ input: { id: east(w).step, direction: 'down' }, version: 1 }),
  'sequenceStep.remove': (w) => ({ input: { id: east(w).step }, version: 1 }),
  'sequence.enroll': (w) => ({
    input: { sequenceId: east(w).sequence, contactIds: [w.otherContactId] },
  }),
  'sequenceEnrollment.stop': (w) => ({ input: { id: east(w).enrollment }, version: 1 }),
  'sequenceEnrollment.pause': (w) => ({ input: { id: east(w).enrollment }, version: 1 }),
  'sequenceEnrollment.resume': (w) => ({ input: { id: east(w).enrollment }, version: 1 }),
  'sequenceEnrollment.resolve': (w) => ({ input: { id: east(w).enrollment, sent: false } }),
  'dealVendor.add': (w) => ({
    input: { dealId: east(w).deal, vendorId: w.vendor.vendorId, category: 'environmental' },
  }),
  'dealVendor.update': (w) => ({
    input: { id: east(w).engagement, orderedOn: '2026-10-01' },
    version: 1,
  }),
  'dealVendor.receive': (w) => ({
    input: { id: east(w).engagement, receivedOn: '2026-10-05' },
    version: 1,
  }),
  'dealVendor.cancel': (w) => ({ input: { id: east(w).engagement }, version: 1 }),
  'mail.unlinkMessage': (w) => ({
    input: { id: east(w).activity, linkId: east(w).activityLink },
    // A logged mail message needs a synced mailbox; test/sight-activities.test.ts covers that path.
    noControl: true,
  }),
};

export { UNSCOPED_COMMANDS } from './sight-command-unscoped.ts';
