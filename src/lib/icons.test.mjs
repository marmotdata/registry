// Table test for iconSpec. Run with: node --test src/lib/icons.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDER_ICON_FALLBACK } from '@marmotdata/icons';
import { iconSpec } from './icons.ts';

/** @type {Array<[string, string, object]>} */
const cases = [
	['a key the design system has a mark for', 'postgresql', { provider: 'postgresql' }],
	['real artwork kept in the registry', 'dagster', { local: 'dagster', ext: 'png' }],
	['an alias to another provider key', 'firehose', { provider: 'kinesis' }],
	['a product with only its vendor mark', 'spanner', { provider: 'google' }],
	['a community icon nobody has a mark for', 'kelp-warehouse', { icon: PROVIDER_ICON_FALLBACK }],
	['no icon at all', '', { icon: PROVIDER_ICON_FALLBACK }]
];

for (const [name, key, want] of cases) {
	test(`iconSpec: ${name}`, () => {
		assert.deepEqual(iconSpec(key), want);
	});
}

test('the fallback is the neutral plugin glyph', () => {
	assert.equal(PROVIDER_ICON_FALLBACK, 'extension');
});
