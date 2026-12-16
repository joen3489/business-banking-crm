import type { DatabaseSync } from 'node:sqlite';
import { choiceRows } from '../../domain/choices.ts';
import { AMOUNT_MEANINGS, productRows } from '../../domain/products.ts';
import type { ProductRow } from '../../domain/products.ts';
import { PRODUCT_FAMILIES, labelOf } from '../../domain/vocab.ts';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import { ADMIN_CHANGES, archiveConfirm } from './pipeline-admin.ts';
import type { SafeHtml } from '../html.ts';
import { pipelineOptions } from './deal-data.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import { checkboxField, postForm, selectField, table, textField, vocabOptions } from './widgets.ts';

export const PRODUCTS_PATH = '/admin/products';

type Defaults = {
  label: string;
  family: string;
  pipelineId: string;
  amountMeaning: string;
  lending: boolean;
};

/** Label, family, pipeline, amount meaning and the lending flag: the Add and Edit forms. */
function productFields(db: DatabaseSync, values: Defaults): SafeHtml[] {
  return [
    textField('Name', 'label', values.label, { required: true, max: 100 }),
    selectField('Family', 'family', vocabOptions(PRODUCT_FAMILIES, values.family), values.family),
    selectField('Pipeline its deals live in', 'pipelineId', pipelineOptions(db), values.pipelineId),
    selectField('The deal amount is', 'amountMeaning', [...AMOUNT_MEANINGS], values.amountMeaning),
    checkboxField(
      'Lending: show loan terms and offer to book the loan',
      'isLending',
      values.lending,
    ),
  ];
}

function direction(value: string): SafeHtml {
  return html`<input type="hidden" name="direction" value="${value}" />`;
}

function openDealsWith(db: DatabaseSync, sight: Sight, product: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM deals d
       WHERE d.product = ? AND d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(product) as { n: number };
  return row.n;
}

function rowActions(db: DatabaseSync, sight: Sight, row: ProductRow): SafeHtml {
  const base = `${PRODUCTS_PATH}/${encodeURIComponent(row.id)}`;
  if (row.archived_at) {
    return postForm(`${base}/restore`, 'Restore', [], row.version, { small: true });
  }
  const values = {
    label: row.label,
    family: row.family,
    pipelineId: row.pipeline_id,
    amountMeaning: row.amount_meaning,
    lending: row.is_lending === 1,
  };
  const edit = addDetails({
    id: `edit-${row.id}`,
    summary: 'Edit',
    formAction: `${base}/update`,
    body: postForm(`${base}/update`, 'Save', productFields(db, values), row.version),
  });
  const small = { small: true };
  const archive = row.locked
    ? ''
    : archiveConfirm(`${base}/archive`, row.version, {
        openDeals: openDealsWith(db, sight, row.key),
        where: 'this product',
        afterwards: 'Deals keep it; new deals cannot choose it.',
        blocking: false,
      });
  return html`<div class="actions">
    ${edit} ${postForm(`${base}/move`, 'Up', [direction('up')], row.version, small)}
    ${postForm(`${base}/move`, 'Down', [direction('down')], row.version, small)} ${archive}
  </div>`;
}

type View = { db: DatabaseSync; sight: Sight; canEdit: boolean };

function rowHtml({ db, sight, canEdit }: View, row: ProductRow): SafeHtml {
  const marks = [
    row.locked ? pill('Used by concept intake', 'info') : '',
    row.archived_at ? pill('Archived', 'neutral') : '',
  ];
  return html`<tr>
    <td><strong>${row.label}</strong> ${marks}</td>
    <td>${row.pipeline_name}</td>
    <td>${labelOf(AMOUNT_MEANINGS, row.amount_meaning)}</td>
    <td>${row.is_lending ? 'Yes' : 'No'}</td>
    ${canEdit ? html`<td>${rowActions(db, sight, row)}</td>` : ''}
  </tr>`;
}

function familyCard(view: View, title: string, rows: ProductRow[]): SafeHtml {
  const sorted = [
    ...rows.filter((row) => !row.archived_at),
    ...rows.filter((row) => row.archived_at),
  ];
  const headers = ['Product', 'Pipeline', 'Amount means', 'Lending', ...(view.canEdit ? [''] : [])];
  return card(
    title,
    html`<div class="scroll-x">
      ${table(
        headers,
        sorted.map((row) => rowHtml(view, row)),
        'No products.',
      )}
    </div>`,
  );
}

/** The product catalog grouped by family, for admins to add, edit, reorder, archive and restore; managers read it. */
export function productsPage(db: DatabaseSync, sight: Sight, canEdit: boolean): SafeHtml {
  const view = { db, sight, canEdit };
  const rows = productRows(db);
  const families = choiceRows(db, 'product_family');
  const known = new Set(families.map((family) => family.value));
  const groups = families
    .map((family) =>
      familyCard(
        view,
        family.label,
        rows.filter((row) => row.family === family.value),
      ),
    )
    .concat(
      rows.some((row) => !known.has(row.family))
        ? [
            familyCard(
              view,
              'No family',
              rows.filter((row) => !known.has(row.family)),
            ),
          ]
        : [],
    );
  const pipelines = pipelineOptions(db);
  const blank = {
    label: '',
    family: 'other',
    pipelineId: pipelines[0]?.[0] ?? '',
    amountMeaning: 'loan_amount',
    lending: true,
  };
  const add = addDetails({
    id: 'add-product',
    summary: 'Add a product',
    formAction: PRODUCTS_PATH,
    body: postForm(PRODUCTS_PATH, 'Add product', productFields(db, blank)),
  });
  return layout(
    'Products',
    html`${pageHeader(
      'Products',
      `Every deal names one of these products. A product belongs to a family, used to group reports, and to the pipeline its deals live in. Archiving hides a product from new deals; deals that already have it keep it. Families are a choice list.${canEdit ? '' : ` ${ADMIN_CHANGES}`}`,
    )}
    ${
      canEdit
        ? html`<p>
            <a href="/admin/choices?open=list-product_family#list-product_family"
              >Edit the families</a
            >
            · <a href="/admin/pipelines">Pipelines</a>
          </p>`
        : ''
    }
    ${groups} ${canEdit ? card('New product', add) : ''}`,
  );
}
