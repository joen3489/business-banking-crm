import type { VendorMap } from './mapped.ts';

/**
 * AWAITING THE VENDOR'S DOCUMENTATION. RelPro's API is documented only under contract, so nothing
 * here is known yet: every null below is filled in from RelPro's documents (the company lookup's
 * path, the header that carries the key, the parameter names, where the company sits in the answer
 * and what its fields are called). Until then `CRM_RELPRO=1` refuses to start the server.
 *
 * Fields the CRM can keep from a company lookup (keys of `fields`): name, website_url, phone,
 * industry, naics_codes, estimated_num_employees, annual_revenue, founded_year, street_address,
 * city, state, postal_code. RelPro's executives are not kept yet.
 */
export const RELPRO_MAP: VendorMap = {
  vendor: 'RelPro',
  path: null,
  keyHeader: null,
  params: { name: null, domain: null, city: null, state: null, naics: null },
  resultPath: null,
  fields: null,
  unitsPerLookup: null,
};
