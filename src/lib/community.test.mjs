// Table test for the third-party notice. Run with: node --test src/lib/community.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMUNITY_NOTICE, activeInstalls, publishedBy } from './community.ts';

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
	assert.equal(activeInstalls('100+'), '100+ active installs');
	assert.equal(activeInstalls('1k+'), '1k+ active installs');
	assert.equal(activeInstalls(null), null);
	assert.equal(activeInstalls(undefined), null);
});
