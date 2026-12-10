import { addDays } from '../domain/key-dates.ts';

const STEPS = [
  'Send the document checklist',
  'Collect two years of tax returns',
  'Order the appraisal',
  'Schedule the site visit',
  'Review the draft term sheet with the owner',
  'Confirm insurance and collateral valuation',
];

const PURPOSES: Record<string, string> = {
  term_loan: 'Working capital and expansion',
  line_of_credit: 'Seasonal inventory and receivables',
  equipment: 'Purchase of production equipment',
  commercial_real_estate: 'Purchase of owner-occupied building',
};

const COLLATERAL: Record<string, string> = {
  term_loan: 'Blanket lien on business assets',
  line_of_credit: 'Receivables and inventory',
  equipment: 'The equipment financed',
  commercial_real_estate: 'First deed of trust on the property',
};

/** Loan terms and a next step for an open demo deal; every seventh deal has none, so the board shows both. */
export function demoDealTerms(
  index: number,
  product: string,
  today: string,
): Record<string, string | number | null> {
  if (index % 7 === 6) {
    return {};
  }
  const realEstate = product === 'commercial_real_estate';
  return {
    rateBasisPoints: 600 + (index % 5) * 25,
    termMonths: realEstate ? 120 : 60,
    amortizationMonths: realEstate ? 300 : 60,
    purpose: PURPOSES[product] ?? 'General business purposes',
    collateral: COLLATERAL[product] ?? 'To be determined',
    propertyAddress: realEstate ? `${100 + index} Main Street` : null,
    nextStep: STEPS[index % STEPS.length] ?? null,
    nextStepOn: addDays(today, (index % 9) - 3),
  };
}
