import type { DatabaseSync } from 'node:sqlite';
import type { CustomField } from '../../domain/custom-fields.ts';
import { columnKeys, columnOffers, columnsChosen, customOffers } from './column-chooser.ts';
import type { ColumnOffer } from './column-chooser.ts';
import { customColumns, listColumnFields } from './custom-list.ts';
import type { DealFilters, DealListRow } from './deal-data.ts';
import { dealColumns } from './deal-list-table.ts';
import { pickColumns } from './table.ts';
import type { ListColumn } from './table.ts';

const TERM_KEYS = ['rate', 'term', 'nextStep', 'nextStepOn'];

function limitedTo(keys: string | null, wanted: string | undefined): boolean {
  return !wanted || keys === null || keys.split(',').includes(wanted);
}

/**
 * Custom fields a deals list can show (those flagged "show in list"). A field limited to some
 * pipelines or products is left out while the list is filtered to another pipeline or product,
 * from the chooser and the table alike.
 */
export function dealColumnFields(db: DatabaseSync, filters: DealFilters): CustomField[] {
  return listColumnFields(db, 'deal').filter(
    (field) =>
      limitedTo(field.pipelines, filters.pipelineId) && limitedTo(field.products, filters.product),
  );
}

/**
 * The usual columns when nobody chose: Status only while the list is not filtered to one status,
 * and the loan terms when "terms=1" asks for them (as views saved before columns did).
 */
function usualKeys(keys: string[], filters: DealFilters, params: URLSearchParams): string[] {
  const withoutStatus = filters.status === 'all' ? keys : keys.filter((key) => key !== 'status');
  return params.get('terms') === '1' ? [...withoutStatus, ...TERM_KEYS] : withoutStatus;
}

export type DealListColumns = {
  /** Drawn, in order. */
  shown: ListColumn<DealListRow>[];
  /** What the Columns form offers, and which keys it ticks. */
  offers: ColumnOffer[];
  keys: string[];
};

/** The columns of the deals list for this address. */
export function dealListColumns(
  db: DatabaseSync,
  filters: DealFilters,
  params: URLSearchParams,
  today: string,
): DealListColumns {
  const fields = dealColumnFields(db, filters);
  const custom = customColumns<DealListRow>(db, fields);
  const offers = columnOffers('deals', customOffers(custom));
  const chosen = columnKeys('deals', params, offers);
  const keys = columnsChosen('deals', params) ? chosen : usualKeys(chosen, filters, params);
  const shown = pickColumns([...dealColumns({ today, shown: keys }), ...custom], keys, 'name');
  return { shown, offers, keys };
}
