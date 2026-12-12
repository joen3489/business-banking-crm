import { ocrEnabled } from '../cards/ocr.ts';

/** What the card entry points say: "Scan card" only when the server can read text from a photo. */
export function cardActionLabel(ocrOn: boolean = ocrEnabled()): string {
  return ocrOn ? 'Scan card' : 'Add a card';
}

/** The page's own title, to match its entry points. */
export function cardPageTitle(ocrOn: boolean = ocrEnabled()): string {
  return ocrOn ? 'Scan a business card' : 'Add a business card';
}
