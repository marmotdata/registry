// Builds static/index.json, the plugin index running Marmots read to offer plugin updates
// without a Marmot upgrade: every published version of each core plugin, the Marmot releases
// each supports, yanked versions and security advisories, and community_blocks, the statements
// against community plugins in community/moderation.yaml. plugins.yaml is the source of truth for
// core plugins; sign-index.mjs signs the result, and Marmot only trusts it once that signature
// verifies against a key built into the Marmot binary.
//
// Usage:
//   node scripts/build-index.mjs
//   PLUGIN_INDEX_TTL_DAYS=14 node scripts/build-index.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { load } from 'js-yaml';
import { buildIndex } from './lib/index.mjs';
import { parseModeration } from './lib/moderation.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const indexPath = resolve(root, 'static', 'index.json');

// The index is republished daily, well inside this, so a captured copy can only be replayed
// to hide newer advisories for a bounded time.
const ttlDays = Number(process.env.PLUGIN_INDEX_TTL_DAYS ?? 14);

const index = buildIndex({
	src: load(readFileSync(resolve(root, 'plugins.yaml'), 'utf8')),
	moderation: parseModeration(readFileSync(resolve(root, 'community', 'moderation.yaml'), 'utf8')),
	ttlDays
});

writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n');
const advisoryCount = Object.values(index.plugins).reduce(
	(n, p) => n + (p.advisories?.length ?? 0),
	0
);
const blocked = index.community_blocks
	? `, ${index.community_blocks.publishers?.length ?? 0} blocked publishers and ${Object.keys(index.community_blocks.plugins ?? {}).length} community plugins with blocks`
	: '';
console.log(
	`Wrote index ${index.version} with ${Object.keys(index.plugins).length} plugins and ${advisoryCount} advisories${blocked} to ${indexPath}`
);
