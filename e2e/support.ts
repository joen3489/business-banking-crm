/** Shared harness for the browser journeys: a fresh demo server, a headless Chromium and page checks. */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Browser, BrowserContext, BrowserContextOptions, Locator, Page } from 'playwright';
import { buildDemoDatabase } from '../src/demo/build.ts';

type Chromium = { launch(options: { headless: boolean }): Promise<Browser> };

const SERVER_START_MS = 20_000;

function loadChromium(): Chromium | null {
  try {
    return createRequire(import.meta.url)('playwright').chromium as Chromium;
  } catch {
    return null;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

type RunningServer = { origin: string; stop: () => Promise<void> };

function waitForListening(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('demo server did not start')), SERVER_START_MS);
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('CRM listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`demo server exited with ${code}: ${output}`));
    });
  });
}

/** Builds a fresh demo database in a temp folder and starts the real server on a free port. */
export async function startDemoServer(): Promise<RunningServer> {
  const folder = mkdtempSync(join(tmpdir(), 'crm-e2e-'));
  await buildDemoDatabase(join(folder, 'demo.db'));
  const port = await freePort();
  const child = spawn(process.execPath, ['src/server.ts'], {
    env: {
      ...process.env,
      CRM_AUTH_MODE: 'demo',
      NODE_ENV: 'development',
      CRM_DB_PATH: join(folder, 'demo.db'),
      CRM_PORT: String(port),
      CRM_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForListening(child);
  const stop = async () => {
    const closed = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill('SIGTERM');
    await closed;
    rmSync(folder, { recursive: true, force: true });
  };
  return { origin: `http://127.0.0.1:${port}`, stop };
}

/** A browser page that records every server error and console error it sees. */
export type Session = {
  page: Page;
  problems: string[];
  /** Fails the journey if any page answered 4xx or 5xx, or logged a console or page error. */
  assertClean: () => void;
};

export type JourneyEnv = {
  origin: string;
  /** Opens a new private browser window and signs in as the named sample user. */
  signInAs: (name: string, contextOptions?: BrowserContextOptions) => Promise<Session>;
};

function watch(page: Page, origin: string): string[] {
  const problems: string[] = [];
  page.on('response', (response) => {
    if (response.status() >= 400 && response.url().startsWith(origin)) {
      problems.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(`console error: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  return problems;
}

async function openSession(context: BrowserContext, origin: string): Promise<Session> {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const problems = watch(page, origin);
  const assertClean = () => {
    if (problems.length > 0) {
      throw new Error(`Pages misbehaved:\n${problems.join('\n')}`);
    }
  };
  return { page, problems, assertClean };
}

/** Defines one journey test: fresh server, fresh browser, closed again afterwards. Skips without Playwright. */
export function journey(title: string, body: (env: JourneyEnv) => Promise<void>): void {
  const chromium = loadChromium();
  if (chromium === null) {
    test(
      title,
      { skip: 'Playwright cannot be loaded; install it to run the e2e journeys' },
      () => {},
    );
    return;
  }
  test(title, { timeout: 180_000 }, async () => {
    const server = await startDemoServer();
    const browser = await chromium.launch({ headless: true });
    try {
      await body({
        origin: server.origin,
        signInAs: async (name, contextOptions) => {
          const context = await browser.newContext(contextOptions);
          const session = await openSession(context, server.origin);
          await session.page.goto(`${server.origin}/`);
          await session.page.getByRole('button', { name: new RegExp(name) }).click();
          await session.page.waitForLoadState();
          return session;
        },
      });
    } finally {
      await browser.close();
      await server.stop();
    }
  });
}

/** An iPhone 17 in Safari: 402 x 874 points at 3x, touch, and an iOS 26 user agent. */
export const IPHONE_17: BrowserContextOptions = {
  viewport: { width: 402, height: 874 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 ' +
    '(KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
};

/** What a person sees: waits for the element, so a missing heading or row fails with the locator named. */
export function expect(locator: Locator) {
  return {
    toBeVisible: () => locator.first().waitFor({ state: 'visible' }),
    toBeAttached: () => locator.first().waitFor({ state: 'attached' }),
    toBeHidden: () => locator.first().waitFor({ state: 'hidden' }),
    toHaveCount: async (count: number) => {
      const deadline = Date.now() + 10_000;
      while ((await locator.count()) !== count) {
        if (Date.now() > deadline) {
          throw new Error(`Expected ${count} of ${locator}, found ${await locator.count()}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
  };
}

/** Opens a folded form (a details element) by its summary text, as a person clicks it. */
export async function openFolded(page: Page, summary: string): Promise<void> {
  const fold = page.locator('summary', { hasText: summary }).first();
  await fold.click();
}
