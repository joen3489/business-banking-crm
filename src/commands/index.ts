import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { accessCommands } from './access.ts';
import { branchCreate, branchRename } from './branches.ts';
import { directoryCommands } from './directory.ts';
import { companyRelationCommands } from './company-relations.ts';
import { mergeCommands } from './merge.ts';
import { membershipCommands } from './memberships.ts';
import { pipelineCommands } from './pipelines.ts';
import { stageRuleCommands } from './stage-rules.ts';
import { stageTaskCommands } from './stage-tasks.ts';
import { pipelineFieldCommands } from './pipeline-fields.ts';
import { pipelineCopyCommands } from './pipeline-copy.ts';
import { choiceCommands } from './choices.ts';
import { productCommands } from './products.ts';
import { dealCommands } from './deals.ts';
import { relationshipDealCommands } from './relationship-deals.ts';
import { coverageCommands } from './relationship-coverage.ts';
import { dealContactCommands } from './deal-contacts.ts';
import { dealPersonCommands } from './deal-person.ts';
import { afterMeetingCommands } from './after-meeting.ts';
import { afterMeetingUndoCommands } from './after-meeting-undo.ts';
import { relationshipReviewCommands } from './relationship-review.ts';
import { dashboardCommands } from './dashboards.ts';
import { referralCommands } from './referrals.ts';
import { activityCommands } from './activities.ts';
import { taskCommands } from './tasks.ts';
import { loanCommands } from './loans.ts';
import { loanTicklerCommands } from './loan-ticklers.ts';
import { concentrationLimitCommands } from './concentration-limits.ts';
import { mailCommands } from './mail.ts';
import { conceptCommands } from './concept.ts';
import { reportCommands } from './reports.ts';
import { importCommands } from './imports.ts';
import { customFieldCommands } from './custom-fields.ts';
import { customValueCommands } from './custom-values.ts';
import { recordFolderCommands } from './record-folders.ts';
import { userCommands } from './users.ts';
import { userHandoverCommands } from './user-handover.ts';
import { unitCommands } from './units.ts';
import { emailLogCommands } from './email-log.ts';
import { emailTemplateCommands } from './email-templates.ts';
import { sequenceCommands } from './sequences.ts';
import { sequenceEnrollmentCommands } from './sequence-enroll.ts';
import { sequenceRunCommands } from './sequence-run.ts';
import { digestCommands } from './digest.ts';
import { prospectListCommands } from './prospect-lists.ts';
import { prospectEntryCommands } from './prospect-entries.ts';
import { relationshipCommands } from './relationship.ts';
import { vendorCommands } from './vendors.ts';
import { savedViewCommands } from './saved-views.ts';
import { userPreferenceCommands } from './user-preferences.ts';
import { redactionCommands } from './redact.ts';
import { recordViewCommands } from './record-views.ts';
import { retentionCommands } from './retention.ts';
import { signInEventCommands } from './sign-in-events.ts';
import { goalCommands } from './goals.ts';
import { cardCommands } from './cards.ts';
import { eventCommands } from './events.ts';
import { enrichmentCommands } from './enrichment.ts';
import { enrichmentIndustryCommands } from './enrichment-industry.ts';
import { enrichmentPeopleCommands } from './enrichment-people.ts';
import { enrichmentRunCommands } from './enrichment-runs.ts';
import { contactMetCommands } from './contact-met.ts';
import { contactDoNotEmailCommands } from './contact-do-not-email.ts';
import { callTemplateCommands } from './call-templates.ts';
import { tableauFeedCommands } from './tableau-feeds.ts';
import { tableauRmCommands } from './tableau-rm.ts';
import { tableauRunCommands } from './tableau-runs.ts';
import { favoriteCommands } from './favorites.ts';
import { dealPromiseCommands } from './deal-promise.ts';
import { referralOutCommands } from './referrals-out.ts';
import { dealRequestCommands } from './deal-requests.ts';
import { activityNoticeCommands } from './activity-notices.ts';
import { dryRun, execute, executeWithin } from './gateway.ts';
import type { CommandRegistry, DryRun } from './gateway.ts';

/** Every command, by name. Each module adds its commands here. */
export const commandRegistry: CommandRegistry = {
  'branch.create': branchCreate,
  'branch.rename': branchRename,
  ...directoryCommands,
  ...companyRelationCommands,
  ...mergeCommands,
  ...membershipCommands,
  ...pipelineCommands,
  ...stageRuleCommands,
  ...stageTaskCommands,
  ...pipelineFieldCommands,
  ...pipelineCopyCommands,
  ...choiceCommands,
  ...productCommands,
  ...dealCommands,
  ...relationshipDealCommands,
  ...coverageCommands,
  ...dealContactCommands,
  ...dealPersonCommands,
  ...afterMeetingCommands,
  ...afterMeetingUndoCommands,
  ...relationshipReviewCommands,
  ...dashboardCommands,
  ...referralCommands,
  ...activityCommands,
  ...taskCommands,
  ...loanCommands,
  ...loanTicklerCommands,
  ...concentrationLimitCommands,
  ...mailCommands,
  ...conceptCommands,
  ...reportCommands,
  ...importCommands,
  ...userCommands,
  ...userHandoverCommands,
  ...unitCommands,
  ...customFieldCommands,
  ...customValueCommands,
  ...recordFolderCommands,
  ...prospectListCommands,
  ...prospectEntryCommands,
  ...emailLogCommands,
  ...emailTemplateCommands,
  ...sequenceCommands,
  ...sequenceEnrollmentCommands,
  ...sequenceRunCommands,
  ...vendorCommands,
  ...relationshipCommands,
  ...userPreferenceCommands,
  ...digestCommands,
  ...savedViewCommands,
  ...redactionCommands,
  ...recordViewCommands,
  ...retentionCommands,
  ...signInEventCommands,
  ...goalCommands,
  ...cardCommands,
  ...eventCommands,
  ...accessCommands,
  ...enrichmentCommands,
  ...enrichmentIndustryCommands,
  ...enrichmentPeopleCommands,
  ...enrichmentRunCommands,
  ...contactMetCommands,
  ...contactDoNotEmailCommands,
  ...callTemplateCommands,
  ...tableauFeedCommands,
  ...tableauRmCommands,
  ...tableauRunCommands,
  ...favoriteCommands,
  ...activityNoticeCommands,
  ...dealRequestCommands,
  ...referralOutCommands,
  ...dealPromiseCommands,
};

export function runCommand(db: DatabaseSync, actor: Actor, request: unknown): unknown {
  return execute(db, actor, request, commandRegistry);
}

/** Like runCommand, but inside a transaction the caller already opened. */
export function runCommandWithin(db: DatabaseSync, actor: Actor, request: unknown): unknown {
  return executeWithin(db, actor, request, commandRegistry);
}

/** Runs a command and rolls it back, returning what it would have changed. */
export function dryRunCommand(db: DatabaseSync, actor: Actor, request: unknown): DryRun {
  return dryRun(db, actor, request, commandRegistry);
}

/** Whether a request names a command the server runs itself, which the JSON command API refuses. */
export function isInternalCommand(request: unknown): boolean {
  const name = (request as { command?: unknown } | null)?.command;
  return (
    typeof name === 'string' &&
    Object.hasOwn(commandRegistry, name) &&
    !!commandRegistry[name]?.internal
  );
}
