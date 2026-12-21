// Writes community/installs.json from the install counts the Marmot telemetry service serves, after
// checking them against the committed listing. A plugin no longer listed is left out with a
// warning; any other problem fails the run and leaves the committed counts as they are.
//
// Usage: node scripts/receive-installs.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { buildCommunity } from './lib/community.mjs';
import { parseModeration } from './lib/moderation.mjs';
import { fetchInstalls, validateInstalls } from './lib/installs.mjs';
import { readRecords, writeJSON } from './lib/files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const recordsDir = resolve(root, 'community');

const payload = await fetchInstalls();

const { listing } = buildCommunity({
	records: readRecords(recordsDir),
	moderation: parseModeration(readFileSync(resolve(recordsDir, 'moderation.yaml'), 'utf8'))
});
const listed = new Set(listing.map((e) => `${e.namespace}/${e.name}`));

const file = validateInstalls(payload, listed, { warn: (m) => console.log(`::warning::${m}`) });
writeJSON(resolve(recordsDir, 'installs.json'), file);
console.log(`Wrote install counts for ${Object.keys(file.plugins).length} plugins`);
