// Sylon's features. Adding one means one new file and one line in the list below (docs/features.md); its page part
// is listed the same way in public/feature-list.js.
import { registerFeature } from './feature-registry.mjs';
// import * as example from './example.mjs';
import * as marketing from './marketing.mjs';
import * as fica from './fica.mjs';
import * as mandates from './mandates.mjs';
import * as sellerUpdates from './seller-updates.mjs';
import * as matching from './matching.mjs';

for (const feature of [
  // example,
  marketing,
  fica,
  mandates,
  sellerUpdates,
  matching,
]) registerFeature(feature);
