// Sylon's features. Adding one means one new file and one line in the list below (docs/features.md); its page part
// is listed the same way in public/feature-list.js.
import { registerFeature } from './feature-registry.mjs';
// import * as example from './example.mjs';
import * as dealDates from './deal-dates.mjs';
import * as commission from './commission.mjs';
import * as certificates from './certificates.mjs';

for (const feature of [
  // example,
  dealDates,
  commission,
  certificates,
]) registerFeature(feature);
