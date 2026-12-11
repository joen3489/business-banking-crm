#!/usr/bin/env node
// A photo of a page of text: far more than a business card holds.
import console from 'node:console';
console.log('Wes Hartigan');
for (let line = 0; line < 900; line += 1) {
  console.log(`Filler line ${line} of a long page`);
}
console.log('zed.tail@brindlecreekbakery.test');
