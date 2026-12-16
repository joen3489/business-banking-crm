import { z } from 'zod';
import { isMicrosoftUrl } from '../microsoft/trusted-urls.ts';

/** A Graph drive or item id: letters, digits and the few marks Microsoft uses, never prose. */
export const graphIdField = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[\w!.:,@-]+$/, 'must be a Microsoft Graph id');

/** Where "Open in OneDrive" goes: only SharePoint, OneDrive for Business or Graph, never another site. */
export const microsoftWebUrl = z
  .string()
  .max(2000)
  .refine(isMicrosoftUrl, 'must be a Microsoft SharePoint or OneDrive address');
