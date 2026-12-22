// Sylon's features. Adding one means one new file and one line in the list below (docs/features.md); its page part
// is listed the same way in public/feature-list.js.
import { registerFeature } from './feature-registry.mjs';
import { spaceReminders } from './attachments.mjs';
// import * as example from './example.mjs';
import * as marketing from './marketing.mjs';
import * as fica from './fica.mjs';
import * as mandates from './mandates.mjs';
import * as sellerUpdates from './seller-updates.mjs';
import * as matching from './matching.mjs';
import * as dealDates from './deal-dates.mjs';
import * as commission from './commission.mjs';
import * as certificates from './certificates.mjs';
import * as messages from './messages.mjs';

for (const feature of [
  // example,
  marketing,
  fica,
  mandates,
  sellerUpdates,
  matching,
  dealDates,
  commission,
  certificates,
  messages,
  { name: 'file-space', reminders: spaceReminders },
]) registerFeature(feature);
