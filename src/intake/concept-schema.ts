import { z } from 'zod';
import { isEmail } from '../domain/normalize.ts';

/** Control characters other than tab and newline: the intake carries plain text only. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

function plain(max: number) {
  return z
    .string()
    .max(max)
    .refine((text) => !CONTROL.test(text), 'must be plain text');
}

function required(max: number) {
  return plain(max)
    .transform((text) => text.trim())
    .pipe(z.string().min(1, 'is required'));
}

function optional(max: number) {
  return plain(max)
    .nullish()
    .transform((text) => text?.trim() || null);
}

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullish();

/** A path on the concept app: starts with one `/`, no scheme, host, backslash or whitespace. */
const pathField = z
  .string()
  .max(500)
  .regex(/^\/(?![/\\])[^\s\\]*$/, 'must be a relative path starting with /');

export const OUTCOME_REASONS = [
  'not_a_fit',
  'no_response',
  'chose_competitor',
  'withdrew',
  'referred_elsewhere',
  'duplicate',
  'other',
] as const;

const outcomeSchema = z
  .strictObject({
    status: z.enum(['active', 'closed', 'dead']),
    reason: z.enum(OUTCOME_REASONS).nullish(),
  })
  .refine((outcome) => outcome.status !== 'dead' || outcome.reason, {
    message: 'a dead outcome needs a reason',
    path: ['reason'],
  });

export const conceptPayloadSchema = z.strictObject({
  schemaVersion: z.literal(1),
  caseId: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/, 'must be 1 to 64 letters, digits or . _ : -'),
  updatedAt: z.iso.datetime({ offset: true }),
  track: required(40),
  stage: required(40),
  outcome: outcomeSchema,
  contact: z.strictObject({
    firstName: required(80),
    lastName: optional(80),
    email: required(200).refine(isEmail, 'must be an email address'),
    phone: optional(40),
  }),
  business: z.strictObject({
    name: required(200),
    entityType: optional(40),
    naics: optional(10),
    annualRevenueCents: count,
    employees: count,
  }),
  amountCents: count,
  product: optional(40),
  summary: required(20000),
  transcriptExcerpt: required(32000),
  roomPath: pathField,
  memoPath: pathField,
});

export type ConceptPayload = z.output<typeof conceptPayloadSchema>;

/** The command's input: the payload with its two paths already joined to the concept origin. */
export type ConceptIntake = Omit<ConceptPayload, 'roomPath' | 'memoPath'> & {
  roomUrl: string;
  memoUrl: string;
};
