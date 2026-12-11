import { randomBytes } from 'node:crypto';
import type { ConceptConfig } from '../intake/concept-signature.ts';
import type { EnrichmentRuntime } from '../enrichment/config.ts';
import type { TableauRuntime } from '../tableau/runner.ts';
import type { Fetcher, KeyCache } from './jwks.ts';
import type { Sight } from './sight.ts';

/** Every signed-in user is credit union staff; the role decides what they may change. */
export type Role = 'admin' | 'manager' | 'banker' | 'analyst';

export const ROLES: readonly Role[] = ['admin', 'manager', 'banker', 'analyst'];

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

/** `anonymous` is held only by the signed-out actor and is in no access level. */
export type Actor = {
  id: string;
  name: string;
  role: Role | 'anonymous';
  /** How the request arrived when not through the app itself, e.g. `system:mail-sync`; kept in the audit log. */
  via?: string;
  /** What this person may see of the work; attached once per request by the session, else loaded on use (`sightOf`). */
  sight?: Sight;
};

export type AuthMode = 'local' | 'entra' | 'demo';

/** Microsoft Entra ID sign-in for one tenant. */
export type EntraConfig = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  publicOrigin: string;
};

/** What a request needs to know about authentication: the mode and, in entra mode, its config. */
export type AuthRuntime = {
  mode: AuthMode;
  entra: EntraConfig | null;
  /** Entra mode: the HTTP client for Microsoft and the tenant's signing keys. */
  fetch?: Fetcher;
  keys?: KeyCache;
  /** The 32-byte key that seals mailbox refresh tokens (CRM_MAIL_KEY); absent means Outlook connection is unavailable. */
  mailKey?: Buffer;
  /** The credit union's own email domains (CRM_STAFF_EMAIL_DOMAINS). */
  staffDomains?: string[];
  /** The concept intake's secrets and origin (CRM_CONCEPT_*); without them the endpoint answers 503. */
  concept?: ConceptConfig;
  /** The Tableau connection (CRM_TABLEAU=1, or the demo's fake); absent when Tableau is off. */
  tableau?: TableauRuntime;
  /** The enrichment providers that are on (CRM_APOLLO=1 and so on, or the demo's fakes). */
  enrichment?: EnrichmentRuntime;
};

/** Writes the sign-in upsert as a command so it is audited; only `user.signIn` accepts it. */
export const SIGN_IN_ACTOR: Actor = {
  id: 'system:sign-in',
  name: 'Sign-in',
  role: 'admin',
  via: 'system:sign-in',
};

const LOCAL_ACTOR: Actor = { id: 'local-admin', name: 'Local Admin', role: 'admin' };

/** Stands in for the actor on public routes, where no handler reads it. No access level includes its role. */
export const ANONYMOUS_ACTOR: Actor = { id: 'anonymous', name: 'Anonymous', role: 'anonymous' };

/** The CSRF token every local-mode request uses; fixed for the life of the process. */
export const LOCAL_CSRF_TOKEN = randomBytes(32).toString('hex');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function envText(env: Record<string, string | undefined>, name: string): string {
  return env[name]?.trim() ?? '';
}

/** localhost and loopback origins, the only ones that may be plain http. */
export function isLocalOrigin(origin: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
}

export function loadEntraConfig(env: Record<string, string | undefined>): EntraConfig {
  const tenantId = envText(env, 'ENTRA_TENANT_ID');
  const clientId = envText(env, 'ENTRA_CLIENT_ID');
  const clientSecret = envText(env, 'ENTRA_CLIENT_SECRET');
  const publicOrigin = envText(env, 'CRM_PUBLIC_ORIGIN');
  if (!tenantId || !clientId || !clientSecret || !publicOrigin) {
    throw new Error(
      'CRM_AUTH_MODE=entra requires ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET and CRM_PUBLIC_ORIGIN',
    );
  }
  if (!GUID.test(tenantId) || !GUID.test(clientId)) {
    throw new Error(
      'ENTRA_TENANT_ID and ENTRA_CLIENT_ID must be GUIDs (a single tenant, not common)',
    );
  }
  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' && !isLocalOrigin(origin.origin)) {
    throw new Error('CRM_PUBLIC_ORIGIN must be https unless it is localhost');
  }
  return { tenantId: tenantId.toLowerCase(), clientId, clientSecret, publicOrigin: origin.origin };
}

/** Demo mode shows fictional data to anyone who picks a user, so it never runs beside real sign-in. */
function assertDemoAllowed(env: Record<string, string | undefined>): void {
  if (envText(env, 'ENTRA_CLIENT_SECRET')) {
    throw new Error('CRM_AUTH_MODE=demo is refused when ENTRA_CLIENT_SECRET is set');
  }
  if (env.NODE_ENV === 'production' && env.CRM_ALLOW_DEMO !== '1') {
    throw new Error(
      'CRM_AUTH_MODE=demo is refused when NODE_ENV=production unless CRM_ALLOW_DEMO=1',
    );
  }
}

export function resolveAuthMode(env: Record<string, string | undefined>): AuthMode {
  const mode = env.CRM_AUTH_MODE;
  if (mode === 'entra') {
    loadEntraConfig(env);
    return mode;
  }
  if (mode === 'demo') {
    assertDemoAllowed(env);
    return mode;
  }
  if (mode !== 'local') {
    const got = mode === undefined ? 'unset' : mode;
    throw new Error(`CRM_AUTH_MODE must be "local", "entra" or "demo" (got ${got})`);
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('CRM_AUTH_MODE=local is refused when NODE_ENV=production');
  }
  const allowed = ['test', 'development'].includes(env.NODE_ENV ?? '');
  if (!allowed && env.CRM_ALLOW_LOCAL_AUTH !== '1') {
    throw new Error(
      'CRM_AUTH_MODE=local needs NODE_ENV=test or development, or CRM_ALLOW_LOCAL_AUTH=1',
    );
  }
  return mode;
}

export function localActor(): Actor {
  return LOCAL_ACTOR;
}
