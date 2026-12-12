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

const perUser =
  "saved reports are per user, not per team: another user's private report is refused by its owner rule";
const ownView =
  'a saved view is a query string kept per user; sharing is limited to a team on the manager line, and the list it opens applies sight';
const directory = 'shared directory';
const setting = 'setting';
const adminOnly = 'teams admin, admin only';
const runner = 'runner, admin and system sight';
const tableau = 'tableau directory data (feeds, facts, managers), admin only';
const merge =
  'moves directory links; refused (403) when either record carries work the actor cannot see (test/merge-walls.test.ts)';
const enrichment = 'provider facts on a company: directory data, like the company';

/** Commands that touch no team's work, each with the reason. */
export const UNSCOPED_COMMANDS: Record<string, string> = {
  'tableauFeed.create': tableau,
  'tableauFeed.update': tableau,
  'tableauRow.link': tableau,
  'tableauRm.map': tableau,
  'tableauRm.unmap': tableau,
  'tableauCompany.manageRm': tableau,
  'tableau.startRun': `tableau sync ${runner}; the server only, never the JSON API`,
  'tableau.applyRows': `tableau sync ${runner}; the server only, never the JSON API`,
  'tableau.finishRun': `tableau sync ${runner}; the server only, never the JSON API`,
  'tableau.abandonRuns': `tableau sync ${runner}; the server only, never the JSON API`,
  'enrichment.lookupCompany': `${enrichment}; managers and admins, the server only`,
  'enrichment.applyLookup': `enrichment lookup ${runner}; the server only, never the JSON API`,
  'enrichment.startIndustryLookup': `${enrichment}; industry content holds no client data, managers and admins, the server only`,
  'enrichment.applyIndustry': `enrichment lookup ${runner}; the server only, never the JSON API`,
  'enrichment.abandonLookups': `enrichment lookup ${runner}; the server only, never the JSON API`,
  'enrichment.sweep': `enrichment retention ${runner}; the server only, never the JSON API`,
  'company.acceptProfileFact': enrichment,
  'enrichment.planPeople': `enrichment lookup ${runner}; the server only, never the JSON API`,
  'enrichment.recordPeopleUnits': `enrichment lookup ${runner}; the server only, never the JSON API`,
  'enrichment.applyPeople': `enrichment lookup ${runner}; creates directory contacts, the server only, never the JSON API`,
  'enrichment.startRun': `${enrichment}; a bulk run of companies, managers and admins, the server only`,
  'enrichment.skipRunCompany': `enrichment lookup ${runner}; the server only, never the JSON API`,
  'enrichment.finishRun': `enrichment lookup ${runner}; the server only, never the JSON API`,
  'contact.markMet': directory,
  'contact.recordBusinessPurpose': directory,
  'tableau.prune': `tableau housekeeping ${runner}; the server only, never the JSON API`,
  'accessSettings.update': setting,
  'recordView.log':
    'logs who opened a record page the server already showed them; the JSON API refuses it (403)',
  'recordView.prune': `record view housekeeping ${runner}; the server only, never the JSON API`,
  'export.csv': 'a download record carrying the route, filters and row count only',
  'branch.create': setting,
  'branch.rename': setting,
  'branch.archive': setting,
  'branch.restore': setting,
  'company.create': directory,
  'company.update': directory,
  'company.setOwner': directory,
  'company.archive': directory,
  'company.restore': directory,
  'company.setFirstReferral': directory,
  'company.merge': merge,
  'company.undoMerge': merge,
  'contact.merge': merge,
  'contact.undoMerge': merge,
  'contact.create': directory,
  'contact.update': directory,
  'contact.setOwner': directory,
  'contact.archive': directory,
  'contact.restore': directory,
  'contactMethod.add': directory,
  'contactMethod.update': directory,
  'contactMethod.remove': directory,
  'contactMethod.makePrimary': directory,
  'contactMethod.clearBounce': directory,
  'companyContact.add': directory,
  'companyContact.end': directory,
  'companyContact.update': directory,
  'companyRelation.add': directory,
  'companyRelation.update': directory,
  'companyRelation.remove': directory,
  'membership.open': directory,
  'membership.close': directory,
  'membership.reopen': directory,
  'membership.correct': directory,
  'pipeline.create': setting,
  'pipeline.rename': setting,
  'pipeline.archive': setting,
  'pipeline.addStage': setting,
  'pipeline.updateStage': setting,
  'pipeline.moveStage': setting,
  'pipeline.archiveStage': setting,
  'pipeline.unarchiveStage': setting,
  'choice.add': setting,
  'choice.relabel': setting,
  'choice.move': setting,
  'choice.archive': setting,
  'choice.restore': setting,
  'relationship.create':
    'creates a company, people and a new deal from shared ids; every nested command is checked',
  'meeting.afterUndo':
    'undoes the actor own save by its receipt id; every change it reverses runs as a nested command under the actor sight (test/after-meeting.test.ts)',
  'card.save':
    'creates directory rows and the actor own meeting and task; every nested command is checked',
  'event.create': directory,
  'event.update': adminOnly,
  'event.archive': adminOnly,
  'event.restore': adminOnly,
  'deal.create': 'new work from shared company and contact ids, stamped to the creator team',
  'referralSource.create': directory,
  'referralSource.update': directory,
  'referralSource.deactivate': directory,
  'referralSource.activate': directory,
  'mail.connect': 'own mailbox, admin only',
  'mail.disconnect': 'own mailbox; another banker is refused in test/mail-*.test.ts',
  'mail.pause': 'own mailbox, admin only',
  'mail.prune': 'mail runner, own mailbox',
  'mail.storeMessages': 'mail runner, system sight',
  'mail.recordSync': 'mail runner, own mailbox',
  'mailExclusion.add': 'own mailbox setting',
  'mailExclusion.remove': 'own mailbox setting',
  'mailUnlogged.setting': 'own mailbox setting',
  'mailUnlogged.dismiss':
    'own mailbox list; another banker is refused in test/mail-unlogged.test.ts',
  'calendar.storeEvents': 'calendar sync, system sight',
  'calendar.noteProblem': 'calendar sync, own mailbox',
  'concept.intake': 'intake webhook, admin and system sight',
  'report.update': perUser,
  'report.archive': perUser,
  'report.save': 'a new definition; reports run under each viewer sight',
  'import.row': 'import, admin and system sight',
  'import.update': 'import, admin and system sight',
  'import.activity': 'import, admin and system sight; only an import actor may run it',
  'import.undo': 'admin only; archives what one import batch created',
  'user.preRegister': 'user directory, admin only',
  'importMapping.set': setting,
  'importMapping.remove': setting,
  'user.signIn': 'sign-in, admin and system sight',
  'user.setBranch': 'user directory, admin only',
  'user.setUnit': 'admin only; moves people and optionally their work between teams',
  'user.disable': 'user directory, admin only',
  'user.handover':
    'managers and admins; refuses people and work outside the actor sight itself (test/user-handover.test.ts)',
  'user.enable': 'user directory, admin only',
  'user.setTheme': 'own preference',
  'user.setListOwner': 'own preference',
  'savedView.create': ownView,
  'savedView.rename': ownView,
  'savedView.share': ownView,
  'savedView.delete': ownView,
  'record.redact': 'admin only; admins see every team',
  'unit.create': adminOnly,
  'unit.rename': adminOnly,
  'unit.move': adminOnly,
  'unit.setSegregated': adminOnly,
  'unit.archive': adminOnly,
  'unit.restore': adminOnly,
  'unitLink.set': adminOnly,
  'unitLink.remove': adminOnly,
  'customField.create': setting,
  'customField.relabel': setting,
  'customField.move': setting,
  'customField.archive': setting,
  'customField.restore': setting,
  'library.configure': 'library setting, admin only',
  'prospectList.create': 'a new list for the actor, stamped to their team',
  'emailTemplate.create': 'template directory',
  'emailTemplate.update': 'template directory',
  'emailTemplate.archive': 'template directory',
  'emailTemplate.restore': 'template directory',
  'holiday.add': setting,
  'holiday.remove': setting,
  'holiday.addFederal': setting,
  'sequence.create': 'a new sequence for the actor, stamped to their team',
  'sequenceStep.claim': `sequence ${runner}`,
  'sequenceStep.record': `sequence ${runner}`,
  'sequenceEnrollment.hold': `sequence ${runner}`,
  'sequenceEnrollment.autoStop': `sequence ${runner}`,
  'vendor.create': 'vendor directory',
  'vendor.update': 'vendor directory',
  'vendor.setStatus': 'vendor directory',
  'vendor.reviewSweep': `vendor review ${runner}`,
  'goal.set': 'goals are not work rows; the handler refuses a team outside the manager line',
  'goal.remove': 'goals are not work rows; the handler refuses a team outside the manager line',
  'goal.saveGrid':
    'goals are not work rows; each cell runs goal.set, which refuses a team outside the manager line',
  'goal.copyForward': 'goals are not work rows; copies only goals of teams in the manager line',
  'forecast.snapshot': `forecast snapshot ${runner}`,
};
