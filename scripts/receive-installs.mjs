// Writes community/installs.json from the install counts in a repository_dispatch, after checking
// them against the committed listing. The installs workflow passes the dispatch's client_payload in
// INSTALLS_PAYLOAD; any problem fails the run and leaves the committed counts as they are.
//
// Usage: INSTALLS_PAYLOAD='{"installs":{"kelp-data/warehouse":"10+"}}' node scripts/receive-installs.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { buildCommunity } from './lib/community.mjs';
import { parseModeration } from './lib/moderation.mjs';
import { validateInstalls } from './lib/installs.mjs';
import { readRecords, writeJSON } from './lib/files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const recordsDir = resolve(root, 'community');

const raw = process.env.INSTALLS_PAYLOAD ?? '';
if (raw.length > 1 << 20) throw new Error('the payload is larger than 1 MiB');
const payload = JSON.parse(raw);

const { listing } = buildCommunity({
	records: readRecords(recordsDir),
	moderation: parseModeration(readFileSync(resolve(recordsDir, 'moderation.yaml'), 'utf8'))
});
const listed = new Set(listing.map((e) => `${e.namespace}/${e.name}`));

const file = validateInstalls(payload, listed);
writeJSON(resolve(recordsDir, 'installs.json'), file);
console.log(`Wrote install counts for ${Object.keys(file.plugins).length} plugins`);
