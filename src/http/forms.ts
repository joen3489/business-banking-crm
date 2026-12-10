import { runCommand } from '../commands/index.ts';
import { localInputToUtc } from '../domain/time-zone.ts';
import { parseDollars, parsePercent } from '../money.ts';
import { htmlResult } from './router.ts';
import type { RouteContext, RouteResult } from './router.ts';
import type { SafeHtml } from './html.ts';
import { resolvePickers } from './pages/picker.ts';

/** How a form field becomes a command input value. `dollars` reads the `<name>Dollars` field and `percent` the `<name>Percent` field. */
export type FieldKind = 'text' | 'int' | 'dollars' | 'percent' | 'flag' | 'localTime';
export type FieldSpec = Record<string, FieldKind>;

export function page(body: SafeHtml): RouteResult {
  return htmlResult(200, body);
}

export function redirect(location: string): RouteResult {
  return { status: 303, headers: { Location: location } };
}

export function pathTo(prefix: string, id: string, suffix = ''): string {
  return `${prefix}/${encodeURIComponent(id)}${suffix}`;
}

export async function readForm(context: RouteContext): Promise<URLSearchParams> {
  const form = new URLSearchParams(await context.readBody());
  resolvePickers(context.db, form);
  return form;
}

export function parseExpectedVersion(raw: string | null): number | undefined {
  return raw === null || raw === '' ? undefined : Number(raw);
}

function formFieldName(name: string, kind: FieldKind): string {
  if (kind === 'dollars') {
    return `${name.replace(/Cents$/, '')}Dollars`;
  }
  return kind === 'percent' ? `${name.replace(/BasisPoints$/, '')}Percent` : name;
}

function fieldValue(form: URLSearchParams, name: string, kind: FieldKind): unknown {
  if (kind === 'flag') {
    return form.has(name);
  }
  const formName = formFieldName(name, kind);
  const raw = (form.get(formName) ?? '').trim();
  if (raw === '') {
    return null;
  }
  if (kind === 'int') {
    return Number(raw);
  }
  if (kind === 'dollars') {
    return parseDollars(raw);
  }
  if (kind === 'localTime') {
    return localInputToUtc(raw);
  }
  return kind === 'percent' ? parsePercent(raw) : raw;
}

export function formFields(form: URLSearchParams, spec: FieldSpec): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [name, kind] of Object.entries(spec)) {
    fields[name] = fieldValue(form, name, kind);
  }
  return fields;
}

export type CommandResult = { id: string; version: number };

/** Runs a command from a posted form: `extra` values win over form fields of the same name. */
export async function runForm(
  context: RouteContext,
  command: string,
  spec: FieldSpec,
  extra: Record<string, unknown> = {},
  versionOverride?: number,
): Promise<CommandResult> {
  const form = await readForm(context);
  return runCommand(context.db, context.actor, {
    command,
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: { ...formFields(form, spec), ...extra },
    expectedVersion: versionOverride ?? parseExpectedVersion(form.get('expectedVersion')),
  }) as CommandResult;
}

/**
 * A POST to a command about a child row (a grant, a prospect, a room document) shown on a parent's
 * page. `parentPath` finds the parent, and refuses with 404 when the row is not under it; then the
 * form runs the command and returns to the parent.
 */
export function parentAction(
  command: string,
  spec: FieldSpec,
  parentPath: (context: RouteContext) => string,
  extra: (context: RouteContext) => Record<string, unknown>,
) {
  return async (context: RouteContext): Promise<RouteResult> => {
    const back = parentPath(context);
    await runForm(context, command, spec, extra(context));
    return redirect(back);
  };
}
