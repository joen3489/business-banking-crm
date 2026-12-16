import type { DatabaseSync } from 'node:sqlite';
import {
  AMOUNT_TIPS,
  amountMeaningOf,
  firstProductOfFamily,
  pipelineProducts,
  productOf,
} from '../../domain/products.ts';
import { PRODUCTS, PRODUCT_FAMILIES, labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { pipelineOptions } from './deal-data.ts';
import { pill } from './layout-widgets.ts';
import { selectField } from './widgets.ts';

/** `?pipeline=`, the posted `pipelineId`, the named product's own pipeline, else the first. */
function askedPipeline(db: DatabaseSync, params: URLSearchParams, product: string): string {
  const pipelines = pipelineOptions(db, 'product');
  // A link that names only the product (a renewal from Key dates) opens on that product's pipeline.
  const home = productOf(db, product)?.pipeline_id ?? '';
  const asked = params.get('pipeline') ?? params.get('pipelineId') ?? home;
  return pipelines.some(([id]) => id === asked) ? asked : (pipelines[0]?.[0] ?? '');
}

/** The pipeline and product a new-deal form shows: `?pipeline=` (or the posted `pipelineId`), then its products. */
export function chosenPipelineProduct(
  db: DatabaseSync,
  params: URLSearchParams,
): { pipelineId: string; product: string } {
  // "Start a deal" on an empty family of the share of basket names the family only.
  const family = params.get('family') ?? '';
  const wanted = params.get('product') || (family ? firstProductOfFamily(db, family) : '');
  const pipelineId = askedPipeline(db, params, wanted);
  const offered = pipelineProducts(db, pipelineId);
  const product = offered.some(([key]) => key === wanted) ? wanted : (offered[0]?.[0] ?? '');
  return { pipelineId, product };
}

/** Redraws the form through a GET, so the products and the product's own fields follow; no script needed. */
export function productRefreshButton(action: string): SafeHtml {
  return html`<button
    type="submit"
    class="small"
    formmethod="get"
    formaction="${action}"
    formnovalidate
  >
    Show products and fields for this choice
  </button>`;
}

/** The product picker of a deal form: the pipeline's active products, plus the deal's own. */
export function productSelect(
  db: DatabaseSync,
  pipelineId: string,
  product: string,
  label = 'Product',
): SafeHtml {
  return selectField(label, 'product', [...pipelineProducts(db, pipelineId, product)], product);
}

/** "Loan amount", "Expected balance", "Annual volume" or "Annual fees", with what it means. */
export function amountNote(db: DatabaseSync, product: string): SafeHtml {
  return html`<p class="muted">${AMOUNT_TIPS[amountMeaningOf(db, product)] ?? ''}</p>`;
}

/** A product's label with a small family pill, for headers, cards and lists. */
export function productTag(product: string | null, family: string | null): SafeHtml {
  const familyPill = family ? html` ${pill(labelOf(PRODUCT_FAMILIES, family))}` : '';
  return html`<span class="product-tag">${labelOf(PRODUCTS, product)}${familyPill}</span>`;
}

export function productWithFamily(db: DatabaseSync, product: string | null): SafeHtml {
  return productTag(product, productOf(db, product)?.family ?? null);
}
