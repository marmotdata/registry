import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { load } from 'js-yaml';
import { buildIndex } from '../lib/index.mjs';
import { parseModeration } from '../lib/moderation.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const testdata = (name) => readFileSync(resolve(here, '..', 'testdata', name), 'utf8');
const now = new Date('2026-12-18T00:00:00Z');

// testdata/community_blocks.json is a byte-for-byte copy of marmot's internal/plugin/index/testdata/community_blocks.json, which marmot's Go tests read with unknown fields refused. Writing exactly that file here keeps the two sides from drifting apart.
test('community_blocks are written exactly as Marmot reads them', () => {
	const index = buildIndex({ src: { plugins: [] }, moderation: parseModeration(testdata('moderation.yaml')), now, ttlDays: 14 });
	assert.equal(JSON.stringify(index, null, 2) + '\n', testdata('community_blocks.json'));
});

test('an index with no moderation has no community_blocks key', () => {
	const index = buildIndex({ src: { plugins: [] }, moderation: parseModeration('publishers: []\nplugins: {}\n'), now });
	assert.equal('community_blocks' in index, false);
});

test('no community plugin can enter the versions the index vouches for', () => {
	const digest = 'sha256:' + 'a'.repeat(64);
	const src = {
		plugins: [
			{ namespace: 'marmotdata', name: 'postgresql', official: true, versions: [{ version: '0.3.0', digest }] },
			// Every shape a community plugin could take in plugins.yaml, by mistake or on purpose.
			{ namespace: 'kelp-data', name: 'snowflake', official: true, versions: [{ version: '0.2.0', digest }] },
			{ namespace: 'kelp-data', name: 'warehouse', official: false, versions: [{ version: '0.2.0', digest }] },
			{ namespace: 'marmotdata', name: 'kelp-data/snowflake', official: true, versions: [{ version: '0.2.0', digest }] },
			{ namespace: 'marmotdata', name: 'mysql', official: false, versions: [{ version: '0.2.0', digest }] }
		]
	};
	const moderation = parseModeration(testdata('moderation.yaml'));
	const index = buildIndex({ src, moderation, now });
	assert.deepEqual(Object.keys(index.plugins), ['postgresql']);
	for (const name of Object.keys(index.plugins)) assert.equal(name.includes('/'), false);
	// Blocks never carry a version list or a digest to trust, only digests to refuse.
	for (const p of Object.values(index.community_blocks.plugins)) {
		assert.equal('versions' in p, false);
		for (const y of p.yanked ?? []) assert.notEqual(y.block, false);
	}
});

test('the real plugins.yaml and moderation.yaml build an index without community plugins', () => {
	const root = resolve(here, '..', '..');
	const index = buildIndex({
		src: load(readFileSync(resolve(root, 'plugins.yaml'), 'utf8')),
		moderation: parseModeration(readFileSync(resolve(root, 'community', 'moderation.yaml'), 'utf8')),
		now
	});
	assert.ok(Object.keys(index.plugins).length > 0);
	for (const name of Object.keys(index.plugins)) assert.match(name, /^[a-z0-9][a-z0-9_-]*$/);
});

test('moderation.yaml mistakes are refused', () => {
	const bad = [
		['publishers:\n  - owner_id: kelp\n    reason: x\n', /numeric GitHub ID/],
		['publishers:\n  - owner_id: 4411\n', /reason is required/],
		['plugins:\n  Kelp/Snow:\n    delisted: true\n    reason: x\n', /lower case/],
		['plugins:\n  kelp-data/snowflake:\n    delisted: true\n', /reason is required/],
		['plugins:\n  kelp-data/snowflake:\n    yanked:\n      - version: 0.2.0\n        block: true\n        reason: x\n', /must name its digest/],
		['plugins:\n  kelp-data/snowflake:\n    yanked:\n      - version: latest\n        reason: x\n', /version such as/],
		['plugins:\n  kelp-data/snowflake:\n    advisories:\n      - id: A\n        severity: urgent\n        affected: "<1.0.0"\n        fixed: 1.0.0\n        summary: x\n', /severity/],
		['plugins:\n  kelp-data/snowflake:\n    advisories:\n      - id: A\n        severity: high\n        affected: "<=1.0.0"\n        fixed: 1.0.0\n        summary: x\n', /is affected/],
		['plugin: {}\n', /unknown key/]
	];
	for (const [yaml, message] of bad) assert.throws(() => parseModeration(yaml), message, yaml);
});
