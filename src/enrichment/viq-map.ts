import type { VendorMap } from './mapped.ts';

/**
 * AWAITING THE VENDOR'S DOCUMENTATION. Vertical IQ's API is documented only under contract, so
 * nothing here is known yet: every null below is filled in from Vertical IQ's documents (the
 * industry lookup's path, the header that carries the key, the NAICS parameter's name, where the
 * industry profile sits in the answer and what its reference is called). Until then `CRM_VIQ=1`
 * refuses to start the server.
 *
 * Vertical IQ is industry level: it is asked for a NAICS code and the only key of `fields` the CRM
 * keeps is `industry_profile_ref`, the provider's own reference to that industry's profile.
 */
export const VIQ_MAP: VendorMap = {
  vendor: 'Vertical IQ',
  path: null,
  keyHeader: null,
  params: { name: null, domain: null, city: null, state: null, naics: null },
  resultPath: null,
  fields: null,
  unitsPerLookup: null,
};
