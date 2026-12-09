import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { assertSameOrigin } from '../src/http/security.ts';

function request(headers: Record<string, string>): IncomingMessage {
  return { headers: { host: 'crm.example.test', ...headers } } as unknown as IncomingMessage;
}

test('a request from the same origin is allowed', () => {
  assert.doesNotThrow(() => assertSameOrigin(request({ origin: 'https://crm.example.test' })));
});

test('a request from another origin is refused', () => {
  assert.throws(
    () => assertSameOrigin(request({ origin: 'https://evil.example' })),
    /Cross-origin request refused/,
  );
});

test('a browser form post with Origin null from the same origin is allowed', () => {
  // Referrer-Policy: no-referrer makes browsers send `Origin: null` on same-origin form posts.
  const req = request({ origin: 'null', 'sec-fetch-site': 'same-origin' });
  assert.doesNotThrow(() => assertSameOrigin(req));
});

test('Origin null is refused unless the browser marks the request same-origin', () => {
  assert.throws(
    () => assertSameOrigin(request({ origin: 'null', 'sec-fetch-site': 'cross-site' })),
    /Missing Origin header/,
  );
  assert.throws(() => assertSameOrigin(request({ origin: 'null' })), /Missing Origin header/);
});

test('a request without an Origin header needs Sec-Fetch-Site same-origin', () => {
  assert.doesNotThrow(() => assertSameOrigin(request({ 'sec-fetch-site': 'same-origin' })));
  assert.throws(() => assertSameOrigin(request({})), /Missing Origin header/);
});

test('with an expected origin the Origin header is compared to it, not to Host', () => {
  const expected = 'https://crm.example.test';
  const behindProxy = (origin: string) => request({ origin, host: 'internal:4410' });
  assert.doesNotThrow(() => assertSameOrigin(behindProxy('https://crm.example.test'), expected));
  assert.throws(
    () => assertSameOrigin(behindProxy('https://internal:4410'), expected),
    /Cross-origin request refused/,
  );
  assert.throws(
    () => assertSameOrigin(request({ origin: 'http://crm.example.test' }), expected),
    /Cross-origin request refused/,
  );
  assert.throws(() => assertSameOrigin(request({ origin: 'not a url' }), expected), /Cross-origin/);
});
