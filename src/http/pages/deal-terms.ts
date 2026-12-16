import type { FieldSpec } from '../forms.ts';
import type { SafeHtml } from '../html.ts';
import { longDate } from './record-layout.ts';
import type { SummaryItem } from './record-layout.ts';
import { html } from '../html.ts';
import { COLLATERAL_TYPES, labelOf } from '../../domain/vocab.ts';
import { FieldGroup, dateField, selectField, textField, vocabOptions } from './widgets.ts';

/** The loan terms and next step a deal holds, as stored. */
export type DealTerms = {
  rate_bps: number | null;
  term_months: number | null;
  amortization_months: number | null;
  purpose: string | null;
  collateral: string | null;
  /** Absent where a list does not read it. */
  collateral_type?: string | null;
  property_address: string | null;
  next_step: string | null;
  next_step_on: string | null;
};

/** How the terms are read from a posted deal form. */
export const TERMS_SPEC: FieldSpec = {
  rateBasisPoints: 'percent',
  termMonths: 'int',
  amortizationMonths: 'int',
  purpose: 'text',
  collateral: 'text',
  collateralType: 'text',
  propertyAddress: 'text',
  nextStep: 'text',
  nextStepOn: 'text',
};

/** A rate in basis points as people type it: 6.25. */
export function percentText(basisPoints: number | null | undefined): string {
  return basisPoints === null || basisPoints === undefined ? '' : (basisPoints / 100).toFixed(2);
}

/** The collateral type select a deal and a loan share; the concentration report groups by it. */
export function collateralTypeField(current: string | null | undefined): SafeHtml {
  const options = vocabOptions(COLLATERAL_TYPES, current);
  return selectField('Collateral type', 'collateralType', options, current ?? '', 'Not set');
}

/** The "Loan terms" group of the new and edit deal forms. */
export function termInputs(terms: Partial<DealTerms> = {}): SafeHtml[] {
  return [
    textField('Rate (%)', 'ratePercent', percentText(terms.rate_bps), { max: 6 }),
    textField('Term (months)', 'termMonths', terms.term_months, { type: 'number', max: 3 }),
    textField('Amortization (months)', 'amortizationMonths', terms.amortization_months, {
      type: 'number',
      max: 3,
    }),
    textField('Purpose', 'purpose', terms.purpose, { max: 200 }),
    textField('Collateral', 'collateral', terms.collateral, { max: 500 }),
    collateralTypeField(terms.collateral_type),
    textField('Property address', 'propertyAddress', terms.property_address, { max: 300 }),
  ];
}

/** The loan terms behind a fold, which opens again when the form comes back with a problem. */
export function loanTermsFold(inputs: SafeHtml[]): SafeHtml {
  return new FieldGroup(
    inputs,
    (inner, failed) =>
      html`<details class="terms-fold" ${failed ? 'open' : ''}>
        <summary>Loan terms (optional)</summary>
        <div class="field-grid">${inner}</div>
      </details>`,
  );
}

/** The next step and its date, which sit near the top of a deal. */
export function nextStepInputs(terms: Partial<DealTerms> = {}): SafeHtml[] {
  return [
    textField('Next step', 'nextStep', terms.next_step, { max: 200 }),
    dateField('Next step on', 'nextStepOn', terms.next_step_on),
  ];
}

function months(value: number | null): string {
  return value === null ? '' : `${value} months`;
}

/** The terms block of the deal summary; empty values show blank. */
export function termItems(terms: DealTerms): SummaryItem[] {
  return [
    { label: 'Rate', value: terms.rate_bps === null ? '' : `${percentText(terms.rate_bps)}%` },
    { label: 'Term', value: months(terms.term_months) },
    { label: 'Amortization', value: months(terms.amortization_months) },
    { label: 'Purpose', value: terms.purpose ?? '' },
    { label: 'Collateral', value: terms.collateral ?? '' },
    { label: 'Collateral type', value: labelOf(COLLATERAL_TYPES, terms.collateral_type ?? null) },
    { label: 'Property address', value: terms.property_address ?? '' },
  ];
}

export function nextStepItems(terms: DealTerms): SummaryItem[] {
  return [
    { label: 'Next step', value: terms.next_step ?? '', strong: true },
    { label: 'Next step on', value: longDate(terms.next_step_on) },
  ];
}
