import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { activeChoices } from '../domain/choices.ts';
import { heldFamiliesByCompany } from '../domain/holdings.ts';
import { productDealSql } from '../domain/relationships.ts';
import { PRODUCT_FAMILIES, labelOf } from '../domain/vocab.ts';
import { ownerFilter } from '../http/pages/filters.ts';
import { companyPath } from '../http/paths.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type Client = { id: string; legal_name: string; owner_name: string | null };

/** Families with an open product deal the viewer sees, by company. */
function openFamiliesByCompany(db: DatabaseSync, sight: Sight): Map<string, Set<string>> {
  const rows = db
    .prepare(
      `SELECT DISTINCT d.company_id, pr.family FROM deals d JOIN products pr ON pr.key = d.product
       WHERE d.status = 'open' AND d.archived_at IS NULL AND ${productDealSql('d')}
         AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .all() as { company_id: string; family: string }[];
  const open = new Map<string, Set<string>>();
  rows.forEach((row) =>
    open.set(row.company_id, (open.get(row.company_id) ?? new Set()).add(row.family)),
  );
  return open;
}

/** Companies (not archived) matching the owner filter, by name. */
function clients(context: ReportContext): Client[] {
  const { db, actor, filters } = context;
  const owner = ownerFilter('c.owner_id', filters.owner, actor.id);
  return db
    .prepare(
      `SELECT c.id, c.legal_name, u.display_name AS owner_name
       FROM companies c LEFT JOIN users u ON u.id = c.owner_id
       WHERE c.archived_at IS NULL ${owner ? `AND ${owner.sql}` : ''}
       ORDER BY c.legal_name COLLATE NOCASE, c.id`,
    )
    .all(...(owner?.params ?? [])) as Client[];
}

const familyNames = (keys: Iterable<string>) =>
  [...keys].map((key) => labelOf(PRODUCT_FAMILIES, key)).join(', ');

/**
 * Cross-sell gaps: for each product family, the companies that hold something with us (Tableau
 * mapped columns or booked loans the viewer sees) but neither hold that family nor have an open
 * product deal in it. Each row offers Start a deal with the company and family filled in.
 */
export function crossSellSections(context: ReportContext): Section[] {
  const { db, actor, params } = context;
  const sight = sightOf(db, actor);
  const held = heldFamiliesByCompany(db, sight);
  const open = openFamiliesByCompany(db, sight);
  const holders = clients(context).filter((client) => held.has(client.id));
  const asked = params.get('family') ?? '';
  const families = activeChoices(PRODUCT_FAMILIES).filter(([key]) => !asked || key === asked);
  return families.map(([family, label]) => {
    const gaps = holders.filter(
      (client) => !held.get(client.id)?.has(family) && !open.get(client.id)?.has(family),
    );
    const rows: Cell[][] = gaps.map((client) => [
      { text: client.legal_name, href: companyPath(client.id) },
      client.owner_name ?? 'Unassigned',
      familyNames(held.get(client.id) ?? []),
      familyNames(open.get(client.id) ?? []),
      {
        text: 'Start a deal',
        href: `/deals/new?${new URLSearchParams({ companyId: client.id, family })}`,
      },
    ]);
    return {
      slug: `gap-${family}`,
      title: `No ${label} (${gaps.length})`,
      headers: ['Company', 'Relationship manager', 'Holds now', 'Open deals in', 'Next step'],
      phone: ['r-title', 'r-sub', 'r-sub', '', 'r-act'],
      rows,
      numeric: [],
      empty: `Every client holds or is discussing ${label}.`,
    };
  });
}
