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

/**
 * AWAITING THE VENDOR'S DOCUMENTATION. The industry call: asked for a NAICS code, it answers with an
 * outlook, talking points and a profile. Every null is filled in from Vertical IQ's documents (the
 * path, the NAICS parameter's name, where the industry sits in the answer, what each part is called,
 * and which of the vendor's words mean growing, stable and declining). `CRM_VIQ=1` refuses to start
 * until this and `VIQ_MAP` are both filled in. Only the NAICS code is ever sent.
 */
export type IndustryMap = {
  path: string | null;
  naicsParam: string | null;
  /** Where the industry is in the answer, as dot-separated keys (empty for the root). */
  resultPath: string | null;
  /** Names inside the industry: the outlook, the profile's title and reference, the talking points. */
  fields: { outlook: string; title: string; ref: string; points: string } | null;
  /** The vendor's outlook words (lower case) and which of ours each means. */
  outlookWords: Record<string, 'growing' | 'stable' | 'declining'> | null;
  unitsPerLookup: number | null;
};

export const VIQ_INDUSTRY_MAP: IndustryMap = {
  path: null,
  naicsParam: null,
  resultPath: null,
  fields: null,
  outlookWords: null,
  unitsPerLookup: null,
};
