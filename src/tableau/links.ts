import { tableauOrigin } from './client.ts';
import type { TableauConfig } from './client.ts';

let current: Pick<TableauConfig, 'baseUrl' | 'site'> | null = null;

/** Where Open in Tableau links point; set once when the app starts, null when Tableau is off. */
export function useTableauLinks(config: TableauConfig | null): void {
  current = config ? { baseUrl: tableauOrigin(config), site: config.site } : null;
}

/** A view in Tableau's web address, filtered to one value of one of its fields; null when links are off. */
export function viewLink(viewPath: string, field: string, value: string): string | null {
  if (!current || viewPath === '') {
    return null;
  }
  const site = current.site ? `site/${encodeURIComponent(current.site)}/` : '';
  const query = `${encodeURIComponent(field)}=${encodeURIComponent(value)}`;
  return `${current.baseUrl}/#/${site}views/${viewPath}?${query}`;
}
