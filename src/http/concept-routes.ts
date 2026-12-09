import { createHash } from 'node:crypto';
import { CONCEPT_ACTOR } from '../commands/concept.ts';
import { runCommand } from '../commands/index.ts';
import { describeIssues } from '../commands/messages.ts';
import { AppError } from '../errors.ts';
import { conceptPayloadSchema } from '../intake/concept-schema.ts';
import type { ConceptIntake } from '../intake/concept-schema.ts';
import {
  INTAKE_BODY_LIMIT,
  checkSignature,
  checkTimestamp,
  readRawBody,
  usableSecrets,
} from '../intake/concept-signature.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';

function parsePayload(raw: Buffer, origin: string): ConceptIntake {
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new AppError(400, 'Body is not valid JSON');
  }
  const parsed = conceptPayloadSchema.safeParse(json);
  if (!parsed.success) {
    throw new AppError(400, `Invalid intake: ${describeIssues(parsed.error.issues)}`);
  }
  const { roomPath, memoPath, ...rest } = parsed.data;
  return {
    ...rest,
    updatedAt: new Date(rest.updatedAt).toISOString(),
    roomUrl: new URL(roomPath, origin).toString(),
    memoUrl: new URL(memoPath, origin).toString(),
  };
}

async function receive(context: RouteContext): Promise<RouteResult> {
  const { req, auth } = context;
  const secrets = usableSecrets(auth.concept);
  if (!auth.concept || secrets.length === 0) {
    throw new AppError(503, 'Concept intake is not configured');
  }
  const timestamp = checkTimestamp(req, Date.now());
  const raw = await readRawBody(req, INTAKE_BODY_LIMIT);
  checkSignature(req, secrets, timestamp, raw);
  const input = parsePayload(raw, auth.concept.origin);
  const digest = createHash('sha256').update(raw).digest('hex');
  const result = runCommand(context.db, CONCEPT_ACTOR, {
    command: 'concept.intake',
    idempotencyKey: `${input.caseId}:${input.updatedAt}:${digest}`,
    input,
  });
  return { status: 200, type: 'application/json', body: JSON.stringify(result) };
}

/** B8a: the signed intake the Business Banking Concept posts conversations to. */
export const conceptRoutes: Route[] = [
  {
    method: 'POST',
    pattern: '/api/intake/concept',
    access: 'public',
    raw: true,
    webhook: true,
    handler: receive,
  },
];
