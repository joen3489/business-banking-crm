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

/** The collateral type a demo deal or loan of each product carries. */
const COLLATERAL_TYPE: Record<string, string> = {
  term_loan: 'blanket_lien',
  line_of_credit: 'receivables_inventory',
  equipment: 'equipment',
  commercial_real_estate: 'real_estate_owner',
  investment_real_estate: 'real_estate_investment',
  sba_7a: 'blanket_lien',
  sba_504: 'real_estate_owner',
};

/** The demo company whose real estate loan is a participation: we sold 40% and keep 60%. */
const PARTICIPATION_COMPANY = 10;

/** The collateral type of a demo loan, and the participation on the one loan that has one. */
export function demoLoanExtras(product: string, company: number): Record<string, string | number> {
  const extras: Record<string, string | number> = {
    collateralType: COLLATERAL_TYPE[product] ?? 'other',
  };
  if (company === PARTICIPATION_COMPANY && product === 'commercial_real_estate') {
    extras.participation = 'sold';
    extras.participationShareBasisPoints = 6000;
  }
  return extras;
}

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
    collateralType: COLLATERAL_TYPE[product] ?? null,
    propertyAddress: realEstate ? `${100 + index} Main Street` : null,
    nextStep: STEPS[index % STEPS.length] ?? null,
    nextStepOn: addDays(today, (index % 9) - 3),
  };
}
