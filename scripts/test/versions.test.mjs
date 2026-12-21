import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from 'js-yaml';
import { insertVersion } from '../lib/versions.mjs';

const d1 = 'sha256:' + '1'.repeat(64);
const d2 = 'sha256:' + '2'.repeat(64);
const annotations = {
	'io.marmotdata.plugin.marmot-version': '>=0.13.0',
	'org.opencontainers.image.created': '2026-12-20T10:00:00Z'
};

const entry = (name, versions = '') =>
	`  - namespace: marmotdata\n    name: ${name}\n    display_name: ${name}\n    official: true\n    source: https://example.com/${name}\n${versions}`;

const head = 'schema_version: 1\n\nplugins:\n';
const listed = `    versions:\n      - version: 0.1.0\n        digest: ${d1}\n        marmot_version: ">=0.12.0"\n`;

test('a version is appended after the last listed version', () => {
	const src = head + entry('alpha', listed) + '\n' + entry('beta');
	const out = insertVersion(src, { namespace: 'marmotdata', name: 'alpha' }, '0.2.0', d2, annotations);
	const alpha = load(out).plugins[0];
	assert.deepEqual(
		alpha.versions.map((v) => v.version),
		['0.1.0', '0.2.0']
	);
	assert.equal(alpha.versions[1].released.toISOString(), '2026-12-20T10:00:00.000Z');
	assert.equal(alpha.versions[1].marmot_version, '>=0.13.0');
});

test('a plugin with no versions gets a versions block after its last field', () => {
	const src = head + entry('alpha') + '\n\n' + entry('beta', listed);
	const out = insertVersion(src, { namespace: 'marmotdata', name: 'alpha' }, '0.1.0', d2, annotations);
	assert.equal(
		out,
		head +
			entry('alpha') +
			`    versions:\n      - version: 0.1.0\n        digest: ${d2}\n        marmot_version: ">=0.13.0"\n        released: 2026-12-20T10:00:00Z\n` +
			'\n\n' +
			entry('beta', listed)
	);
	const [alpha, beta] = load(out).plugins;
	assert.equal(alpha.versions[0].digest, d2);
	assert.equal(beta.versions[0].digest, d1);
});

test('the last plugin in a file without a trailing newline gets a versions block', () => {
	const src = head + entry('alpha').replace(/\n$/, '');
	const out = insertVersion(src, { namespace: 'marmotdata', name: 'alpha' }, '0.1.0', d2, {});
	assert.equal(out, head + entry('alpha') + `    versions:\n      - version: 0.1.0\n        digest: ${d2}`);
	assert.equal(load(out).plugins[0].versions[0].version, '0.1.0');
});

test('a versions key with no entries is refused, not doubled', () => {
	const src = head + entry('alpha', '    versions:\n');
	assert.throws(() => insertVersion(src, { namespace: 'marmotdata', name: 'alpha' }, '0.1.0', d2, {}), /no entry/);
});
