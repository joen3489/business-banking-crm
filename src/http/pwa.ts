import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors.ts';
import type { Route, RouteResult } from './router.ts';

/** Colors of the sidebar's top edge: the Home Screen app and Safari tint their bars with them. */
export const THEME_COLOR_LIGHT = '#fbfcfa';
export const THEME_COLOR_DARK = '#141a16';
const BACKGROUND_COLOR = '#f3f6f3';

export const MANIFEST_URL = '/manifest.webmanifest';
export const TOUCH_ICON_URL = '/apple-touch-icon.png';
export const SMALL_ICON_URL = '/icons/icon-192.png';

const ICON_FILES = [
  'icon-180.png',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
] as const;
const ICONS = new Map<string, Buffer>(
  ICON_FILES.map((name) => [
    name,
    readFileSync(join(import.meta.dirname, 'static', 'icons', name)),
  ]),
);

const MANIFEST = JSON.stringify({
  name: 'Business CRM',
  short_name: 'CRM',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: BACKGROUND_COLOR,
  theme_color: THEME_COLOR_LIGHT,
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    {
      src: '/icons/icon-maskable-512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
  ],
});

function icon(name: string): RouteResult {
  const bytes = ICONS.get(name);
  if (!bytes) {
    throw new AppError(404, 'Not found');
  }
  return {
    status: 200,
    type: 'image/png',
    bodyBytes: bytes,
    headers: { 'Cache-Control': 'public, max-age=86400' },
  };
}

/** The manifest and icons are public: a phone fetches them before anyone is signed in. */
export const pwaRoutes: Route[] = [
  {
    method: 'GET',
    pattern: MANIFEST_URL,
    access: 'public',
    handler: () => ({
      status: 200,
      type: 'application/manifest+json',
      body: MANIFEST,
      headers: { 'Cache-Control': 'public, max-age=3600' },
    }),
  },
  { method: 'GET', pattern: TOUCH_ICON_URL, access: 'public', handler: () => icon('icon-180.png') },
  {
    method: 'GET',
    pattern: '/icons/:file',
    access: 'public',
    handler: (context) => icon(context.params.file ?? ''),
  },
];
