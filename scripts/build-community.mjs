// Writes the community listing. Updates the committed records, community/<namespace>/<name>.json
// and the README beside each, from build/community/crawl.json and verified.json when a crawl ran,
// then writes what the site and Marmot read: static/community.json (every listed plugin),
// static/community/<namespace>/<name>.json (one plugin, as `marmot plugins install
// <namespace>/<name>` reads it), static/status/<namespace>/<name>.json (every check result) and
// static/status/repositories.json (each repository's plugin, for `marmot plugins status <owner/repo>`).
// community/moderation.yaml delists and yanks; community/installs.json, committed by the installs
// workflow, adds active install counts to the ranking. After a crawl, a new repository turned away
// for naming a plugin another repository holds waits longer each time, in community/crawl-state.json.
//
// Usage:
//   node scripts/build-community.mjs            # on a site build: the listing from the committed records
//   node scripts/build-community.mjs --crawl    # after crawl and verify: update the records first

import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, sep } from 'node:path';
import { buildCommunity } from './lib/community.mjs';
import { backOffClashes } from './lib/crawl.mjs';
import { parseModeration } from './lib/moderation.mjs';
import { readJSON, readRecords, remove, writeJSON, writeText } from './lib/files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const recordsDir = resolve(root, 'community');
const fromCrawl = process.argv.includes('--crawl');

const result = buildCommunity({
	records: readRecords(recordsDir),
	crawl: fromCrawl ? readJSON(resolve(root, 'build', 'community', 'crawl.json'), null) : null,
	verified: fromCrawl ? readJSON(resolve(root, 'build', 'community', 'verified.json'), []) : [],
	moderation: parseModeration(readFileSync(resolve(recordsDir, 'moderation.yaml'), 'utf8')),
	installs: readJSON(resolve(recordsDir, 'installs.json'), { plugins: {} }).plugins ?? {}
});

/** dir/<namespace>/<name><ext>, refusing anything that would land outside dir/<namespace>/. */
function inside(dir, path, ext) {
	if (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9-]{1,38}$/.test(path)) throw new Error(`refusing to write ${JSON.stringify(path).slice(0, 100)}`);
	const target = resolve(dir, `${path}${ext}`);
	if (!target.startsWith(dir + sep)) throw new Error(`refusing to write outside ${dir}`);
	return target;
}

if (fromCrawl) {
	for (const path of result.removed) {
		remove(inside(recordsDir, path, '.json'));
		remove(inside(recordsDir, path, '.md'));
	}
	for (const record of result.records) writeJSON(inside(recordsDir, `${record.namespace}/${record.name}`, '.json'), record);
	for (const [path, text] of result.readmes) writeText(inside(recordsDir, path, '.md'), text);
	const statePath = resolve(recordsDir, 'crawl-state.json');
	if (result.clashes.length) writeJSON(statePath, backOffClashes(readJSON(statePath, {}), result.clashes));
}

const out = resolve(root, 'static');
rmSync(resolve(out, 'community'), { recursive: true, force: true });
rmSync(resolve(out, 'status'), { recursive: true, force: true });
writeJSON(resolve(out, 'community.json'), result.listing);
for (const [id, entry] of result.entries) writeJSON(inside(resolve(out, 'community'), id, '.json'), entry);
for (const [id, status] of result.statuses) writeJSON(inside(resolve(out, 'status'), id, '.json'), status);
writeJSON(resolve(out, 'status', 'repositories.json'), result.repositories);

for (const r of result.unsafe) console.log(`${r}: its owner or plugin name cannot be a file path; left as it was`);
for (const c of result.clashes) console.log(`${c.repository} also names ${c.path}, which ${c.held_by} holds; left as it was`);

const states = {};
for (const r of result.records) states[r.status.state] = (states[r.status.state] ?? 0) + 1;
console.log(`Wrote ${result.listing.length} listed community plugins; records by state: ${JSON.stringify(states)}`);
