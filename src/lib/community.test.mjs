// Table test for the third-party notice. Run with: node --test src/lib/community.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMUNITY_NOTICE, installsValue, officialNames, publishedBy, toListing, totalInstalls } from './community.ts';

test('the notice says who publishes community plugins and who answers for them', () => {
	assert.equal(
		COMMUNITY_NOTICE,
		"Community plugins are published by their authors, not the Marmot project. The Marmot project does not review, maintain or support them and is not responsible for what they do. Marmot checks each release's signature and runs it in a sandbox, but read its permissions and source before you install it."
	);
});

test('a card names its publisher', () => {
	assert.equal(publishedBy('kelp-data'), 'Published by kelp-data, not the Marmot project.');
});

test('a card shows the install bucket only when there is one', () => {
	assert.equal(totalInstalls('100+'), '100+ installs');
	assert.equal(totalInstalls('1k+'), '1k+ installs');
	assert.equal(totalInstalls(null), null);
	assert.equal(totalInstalls(undefined), null);
});

test('a plugin page shows the install bucket, or says there are fewer than 10', () => {
	assert.equal(installsValue('50+'), '50+');
	assert.equal(installsValue(null), 'Fewer than 10');
	assert.equal(installsValue(undefined), 'Fewer than 10');
});

const summary = (over = {}) => ({ namespace: 'copycat', name: 'pg', display_name: 'PostgreSQL', description: '', category: null, icon: 'postgresql', tier: 'community', repository: { url: 'https://github.com/copycat/pg' }, latest_version: '1.0.0', ...over });
const official = officialNames([
	{ name: 'postgresql', display_name: 'PostgreSQL', official: true },
	{ name: 'bigquery', display_name: 'BigQuery', official: true },
	{ name: 'kelp', display_name: 'Kelp', official: false }
]);

test('a community plugin never draws a vendor mark, whatever icon its manifest names', () => {
	assert.equal(toListing(summary()).icon, '');
	assert.equal(toListing(summary({ icon: 'snowflake' })).icon, '');
});

test('a community name that matches an official plugin is marked, however it is spaced or cased', () => {
	assert.equal(toListing(summary(), official).namesOfficial, true);
	assert.equal(toListing(summary({ display_name: 'Big Query', name: 'warehouse' }), official).namesOfficial, true);
	assert.equal(toListing(summary({ display_name: 'Warehouse', name: 'bigquery' }), official).namesOfficial, true);
	assert.equal(toListing(summary({ display_name: 'Kelp', name: 'kelp' }), official).namesOfficial, false, 'only official plugins count');
	assert.equal(toListing(summary({ display_name: 'Postgres tools', name: 'pg-tools' }), official).namesOfficial, false);
});
