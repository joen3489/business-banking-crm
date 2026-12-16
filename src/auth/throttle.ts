/**
 * Counts failed attempts in memory, per client and for everyone together. Past a limit the client,
 * or everyone, is locked out for a fixed time after the failure that crossed it: no guess is
 * checked while locked, so the code compare never runs.
 */
export type ThrottleRule = { limit: number; windowMs: number; lockMs: number };

export type Throttle = {
  /** Milliseconds until this client may try again, or 0 when it may try now. */
  waitFor: (client: string, now?: number) => number;
  fail: (client: string, now?: number) => void;
  /** A right answer clears the client's own count, never the shared one. */
  succeed: (client: string) => void;
};

type Counter = { failures: number[]; lockedUntil: number };

const EVERYONE = '\u0000everyone';
const MAX_CLIENTS = 10_000;

function recent(counter: Counter, now: number, windowMs: number): number[] {
  return counter.failures.filter((at) => now - at < windowMs);
}

export function createThrottle(perClient: ThrottleRule, overall: ThrottleRule): Throttle {
  const counters = new Map<string, Counter>();
  const counterOf = (key: string) => {
    let counter = counters.get(key);
    if (!counter) {
      if (counters.size >= MAX_CLIENTS) {
        const keys = counters.keys();
        const first = keys.next().value;
        counters.delete((first === EVERYONE ? keys.next().value : first) ?? '');
      }
      counter = { failures: [], lockedUntil: 0 };
      counters.set(key, counter);
    }
    return counter;
  };
  const record = (key: string, rule: ThrottleRule, now: number) => {
    const counter = counterOf(key);
    counter.failures = [...recent(counter, now, rule.windowMs), now];
    if (counter.failures.length >= rule.limit) {
      counter.lockedUntil = now + rule.lockMs;
      counter.failures = [];
    }
  };
  return {
    waitFor: (client, now = Date.now()) => {
      const until = Math.max(
        counters.get(client)?.lockedUntil ?? 0,
        counters.get(EVERYONE)?.lockedUntil ?? 0,
      );
      return Math.max(0, until - now);
    },
    fail: (client, now = Date.now()) => {
      record(client, perClient, now);
      record(EVERYONE, overall, now);
    },
    succeed: (client) => {
      counters.delete(client);
    },
  };
}
