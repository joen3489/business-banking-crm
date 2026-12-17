import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { listDashboards } from '../../domain/dashboards.ts';
import { listSavedReports } from '../../reports/builder-saved.ts';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { VENDOR_STATUSES } from '../../domain/vendors.ts';
import { VENDOR_CATEGORIES, labelOf } from '../../domain/vocab.ts';
import { REPORTS } from '../../reports/registry.ts';
import { navPagesFor } from '../nav.ts';
import { companyPath } from '../paths.ts';
import { roleMayAccess } from '../router.ts';
import { wordMatch, wordsOf } from './search-match.ts';
import { contextLine } from './search-queries.ts';
import type { Query, Row, SearchHit } from './search-queries.ts';

const text = (value: string | null | undefined): string => value ?? '';

/** Prospect lists by name or description, the viewer's sight applied. */
export function prospectListQuery(sight: Sight, query: string): Query {
  const match = wordMatch("p.name || ' ' || coalesce(p.description, '')", query);
  return {
    sql: `SELECT p.id, p.name AS title, p.description,
            (SELECT display_name FROM users u WHERE u.id = p.owner_user_id) AS owner,
            (SELECT count(*) FROM prospect_entries e WHERE e.list_id = p.id) AS entries
          FROM prospect_lists p
          WHERE p.archived_at IS NULL AND ${match.sql} AND ${visibleSql(sight, 'prospect_lists', 'p')}
          ORDER BY p.name COLLATE NOCASE, p.id`,
    params: match.params,
    hit: (row) => ({
      href: `/prospecting/${encodeURIComponent(text(row.id))}`,
      title: text(row.title),
      detail: contextLine([
        `${Number(row.entries)} ${Number(row.entries) === 1 ? 'entry' : 'entries'}`,
        row.owner ? `Owner: ${row.owner}` : '',
        row.description,
      ]),
    }),
  };
}

function vendorStatus(row: Row): string {
  return VENDOR_STATUSES.find(([key]) => key === row.status)?.[1] ?? text(row.status);
}

/** Vendors (appraisers, title companies and the like) by company name. Vendors are shared. */
export function vendorQuery(query: string): Query {
  const match = wordMatch("coalesce(c.legal_name, '') || ' ' || coalesce(c.dba_name, '')", query);
  return {
    sql: `SELECT v.company_id AS id, c.legal_name AS title, v.status,
            (SELECT group_concat(category) FROM vendor_categories k WHERE k.vendor_id = v.id)
              AS categories
          FROM vendors v JOIN companies c ON c.id = v.company_id
          WHERE c.archived_at IS NULL AND ${match.sql}
          ORDER BY c.legal_name COLLATE NOCASE, v.id`,
    params: match.params,
    hit: (row) => ({
      href: companyPath(text(row.id)),
      title: text(row.title),
      detail: contextLine([
        vendorStatus(row),
        ...text(row.categories)
          .split(',')
          .map((key) => labelOf(VENDOR_CATEGORIES, key || null)),
      ]),
    }),
  };
}

/** Every query word starts a word of the page's name, or the query is part of it. */
function pageMatches(words: string, query: string): boolean {
  const known = wordsOf(words);
  const lower = words.toLowerCase();
  const wanted = wordsOf(query);
  const each = wanted.every((word) => known.some((key) => key.startsWith(word)));
  return (wanted.length > 0 && each) || lower.includes(query.trim().toLowerCase());
}

/**
 * Pages in the viewer's menu and built-in reports they may open, by name: "forecast" goes
 * straight to the forecast. Pages are not records, so no sight applies.
 */
export function goToHits(role: Actor['role'], query: string): SearchHit[] {
  const pages = navPagesFor(role).map((page) => ({ ...page, detail: 'Page' }));
  const reports = REPORTS.filter((report) => roleMayAccess(report.access, role)).map((report) => ({
    href: `/reports/${report.slug}`,
    label: report.title,
    words: `${report.title} report`,
    detail: 'Report',
  }));
  const hits: SearchHit[] = [];
  for (const item of [...pages, ...reports]) {
    if (pageMatches(item.words, query) && !hits.some((hit) => hit.href === item.href)) {
      hits.push({ href: item.href, title: item.label, detail: item.detail });
    }
  }
  return hits;
}

/**
 * Saved reports and dashboards by name, only those the viewer may open: their own, the ones shared
 * with them, and for an admin all. Opening one still runs every figure with the viewer's own sight.
 */
export function savedHits(db: DatabaseSync, actor: Actor, query: string): SearchHit[] {
  const reports = listSavedReports(db, actor).map((report) => ({
    href: `/reports/saved/${encodeURIComponent(report.id)}`,
    title: report.name,
    detail: report.ownerId === actor.id ? 'Saved report' : `Saved report by ${report.ownerName}`,
  }));
  const boards = listDashboards(db, actor).map((dashboard) => ({
    href: `/dashboards/${encodeURIComponent(dashboard.id)}`,
    title: dashboard.name,
    detail: dashboard.owner_id === actor.id ? 'Dashboard' : `Dashboard by ${dashboard.owner_name}`,
  }));
  return [...reports, ...boards].filter((hit) => pageMatches(hit.title, query));
}
