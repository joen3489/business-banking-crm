import { z } from 'zod';
import { COLLATERAL_TYPES, vocabField } from '../domain/vocab.ts';
import { isoDate } from './shared.ts';
import type { Value } from './shared.ts';

const optionalRate = z
  .number()
  .int()
  .min(0, 'must be between 0% and 30%')
  .max(3000, 'must be between 0% and 30%')
  .nullish();

const optionalMonths = z
  .number()
  .int()
  .min(1, 'must be 1 to 480 months')
  .max(480, 'must be 1 to 480 months')
  .nullish();

const optionalLongText = (max: number) => z.string().trim().max(max).nullish();

/** The loan terms and next step a deal carries. Absent leaves a value alone on update; null clears it. */
export const dealTermFields = {
  rateBasisPoints: optionalRate,
  termMonths: optionalMonths,
  amortizationMonths: optionalMonths,
  purpose: optionalLongText(200),
  collateral: optionalLongText(500),
  collateralType: vocabField(COLLATERAL_TYPES).nullish(),
  propertyAddress: optionalLongText(300),
  nextStep: optionalLongText(200),
  nextStepOn: isoDate.nullish(),
};

type TermInput = {
  [Key in keyof typeof dealTermFields]?: unknown;
};

const COLUMNS: Record<keyof typeof dealTermFields, string> = {
  rateBasisPoints: 'rate_bps',
  termMonths: 'term_months',
  amortizationMonths: 'amortization_months',
  purpose: 'purpose',
  collateral: 'collateral',
  collateralType: 'collateral_type',
  propertyAddress: 'property_address',
  nextStep: 'next_step',
  nextStepOn: 'next_step_on',
};

/** Column values for the terms that were given; blank text becomes null. */
export function termColumns(input: TermInput): Record<string, Value> {
  const columns: Record<string, Value> = {};
  for (const [field, column] of Object.entries(COLUMNS)) {
    const value = input[field as keyof typeof COLUMNS];
    if (value !== undefined) {
      columns[column] = value === '' ? null : (value as Value);
    }
  }
  return columns;
}
