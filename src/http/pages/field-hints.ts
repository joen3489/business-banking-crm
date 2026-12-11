/** What an iPhone needs to show the right keyboard and offer AutoFill for a text field. */
export type FieldHint = { type?: string; inputmode?: string; autocomplete?: string };

const DECIMAL: FieldHint = { inputmode: 'decimal' };
const NUMERIC: FieldHint = { inputmode: 'numeric' };

const BY_NAME: Record<string, FieldHint> = {
  email: { type: 'email', autocomplete: 'email' },
  phone: { type: 'tel', autocomplete: 'tel' },
  companyPhone: { type: 'tel', autocomplete: 'off' },
  website: { type: 'url', autocomplete: 'url' },
  companyWebsite: { type: 'url', autocomplete: 'off' },
  firstName: { autocomplete: 'given-name' },
  lastName: { autocomplete: 'family-name' },
  legalName: { autocomplete: 'organization' },
  street: { autocomplete: 'address-line1' },
  city: { autocomplete: 'address-level2' },
  state: { autocomplete: 'address-level1' },
  postalCode: { autocomplete: 'postal-code', inputmode: 'numeric' },
  ratePercent: DECIMAL,
  defaultProbabilityPercent: DECIMAL,
  ownershipBpsPercent: DECIMAL,
  amortizationMonths: NUMERIC,
  termMonths: NUMERIC,
  employeeCount: NUMERIC,
  stageDays: NUMERIC,
  quietDays: NUMERIC,
  durationMinutes: NUMERIC,
  targetCount: NUMERIC,
};

/** Hints for a field by its name; money fields (`...Dollars`) get the decimal keypad. */
export function hintFor(name: string): FieldHint {
  return BY_NAME[name] ?? (name.endsWith('Dollars') ? DECIMAL : {});
}
