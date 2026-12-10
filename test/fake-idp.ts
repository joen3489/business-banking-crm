import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { EntraConfig } from '../src/auth/actor.ts';

export const TENANT_ID = '11111111-1111-4111-8111-111111111111';
export const CLIENT_ID = '22222222-2222-4222-8222-222222222222';
export const CLIENT_SECRET = 'test-secret';
export const ORIGIN = 'http://crm.example.test';

export const ENTRA: EntraConfig = {
  tenantId: TENANT_ID,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  publicOrigin: ORIGIN,
};

export type Claims = Record<string, unknown>;

export type Signer = { kid: string; privateKey: KeyObject; jwk: Record<string, unknown> };

export function makeSigner(kid = 'key-1'): Signer {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' };
  return { kid, privateKey, jwk };
}

function part(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** A compact JWT. `alg` and the signature can be forged to test refusals. */
export function makeJwt(
  signer: Signer,
  claims: Claims,
  options: { alg?: string; header?: Claims } = {},
): string {
  const header = { alg: options.alg ?? 'RS256', typ: 'JWT', kid: signer.kid, ...options.header };
  const body = `${part(header)}.${part(claims)}`;
  const signature =
    options.alg === 'none' ? '' : sign('RSA-SHA256', Buffer.from(body), signer.privateKey);
  return `${body}.${typeof signature === 'string' ? signature : signature.toString('base64url')}`;
}

/** Claims for a valid id_token with the given nonce; override any field. */
export function goodClaims(nonce: string, overrides: Claims = {}): Claims {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
    aud: CLIENT_ID,
    tid: TENANT_ID,
    oid: randomUUID(),
    nonce,
    iat: now,
    nbf: now,
    exp: now + 3600,
    name: 'Pat Banker',
    preferred_username: 'Pat.Banker@CU.example',
    roles: ['CRM.Banker'],
    ...overrides,
  };
}

/** A stand-in for Microsoft: the signing keys endpoint and the token endpoint. */
export class FakeIdp {
  signer: Signer;
  keysFetched = 0;
  tokenRequests = 0;
  /** What Graph `/me` reports as the mailbox. */
  mailbox = 'pat.banker@cu.example';
  /** Refresh tokens Microsoft still honours; a refresh answers with a new one when `rotate` is on. */
  validRefreshTokens = new Set<string>();
  rotate = true;
  /** A scope the user has not agreed to: a refresh asking for it answers `consent_required`. */
  refuseScope = '';
  lastRefreshScope = '';
  private issued = 0;
  private readonly codes = new Map<string, { idToken: string; challenge: string }>();

  constructor(signer: Signer = makeSigner()) {
    this.signer = signer;
  }

  /** Reads nonce and challenge from an authorize URL and returns a code that redeems `claims`. */
  issueCode(authorizeUrl: string, overrides: Claims = {}, signer: Signer = this.signer): string {
    const query = new URL(authorizeUrl).searchParams;
    const claims = goodClaims(query.get('nonce') ?? '', overrides);
    const code = randomUUID();
    const challenge = query.get('code_challenge') ?? '';
    this.codes.set(code, { idToken: makeJwt(signer, claims), challenge });
    return code;
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith('/discovery/v2.0/keys')) {
      this.keysFetched += 1;
      return Response.json({ keys: [this.signer.jwk] });
    }
    if (url.endsWith('/oauth2/v2.0/token')) {
      this.tokenRequests += 1;
      return this.token(new URLSearchParams(String(init?.body ?? '')));
    }
    if (url.startsWith('https://graph.microsoft.com/v1.0/me?')) {
      return Response.json({ mail: this.mailbox, userPrincipalName: this.mailbox });
    }
    return new Response('not found', { status: 404 });
  };

  private nextRefreshToken(): string {
    this.issued += 1;
    const token = `refresh-token-${this.issued}`;
    this.validRefreshTokens.add(token);
    return token;
  }

  private refresh(form: URLSearchParams): Response {
    const old = form.get('refresh_token') ?? '';
    this.lastRefreshScope = form.get('scope') ?? '';
    if (this.refuseScope && this.lastRefreshScope.includes(this.refuseScope)) {
      return Response.json({ error: 'consent_required' }, { status: 400 });
    }
    if (!this.validRefreshTokens.has(old)) {
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    const body: Record<string, unknown> = { access_token: `access-${old}`, expires_in: 3600 };
    if (this.rotate) {
      this.validRefreshTokens.delete(old);
      body.refresh_token = this.nextRefreshToken();
    }
    return Response.json(body);
  }

  private token(form: URLSearchParams): Response {
    if (form.get('grant_type') === 'refresh_token') {
      return this.refresh(form);
    }
    const entry = this.codes.get(form.get('code') ?? '');
    const verifier = form.get('code_verifier') ?? '';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const valid =
      entry !== undefined &&
      form.get('client_secret') === CLIENT_SECRET &&
      form.get('client_id') === CLIENT_ID &&
      [`${ORIGIN}/auth/callback`, `${ORIGIN}/me/outlook/callback`].includes(
        form.get('redirect_uri') ?? '',
      ) &&
      entry.challenge === challenge;
    return valid
      ? Response.json({
          id_token: entry.idToken,
          access_token: 'access-token-1',
          refresh_token: this.nextRefreshToken(),
        })
      : Response.json({ error: 'invalid_grant' }, { status: 400 });
  }
}
