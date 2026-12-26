// Copies js/ics.js (the one to edit) into the calendar function's folder, which has to be self-contained.
// Run after changing js/ics.js: node scripts/sync-ics.mjs   (tests/ics.test.js enforces it).
import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
copyFileSync(at('js/ics.js'), at('supabase/functions/calendar-feed/ics.js'));
console.log('supabase/functions/calendar-feed/ics.js is up to date');
