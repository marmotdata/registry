import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateInstalls } from '../lib/installs.mjs';

const listed = new Set(['kelp-data/warehouse', 'tern/queue']);

test('listed plugins with known buckets are taken, keys sorted', () => {
	const file = validateInstalls({ installs: { 'tern/queue': '1k+', 'kelp-data/warehouse': '10+' } }, listed);
	assert.deepEqual(file, { plugins: { 'kelp-data/warehouse': '10+', 'tern/queue': '1k+' } });
	assert.deepEqual(Object.keys(file.plugins), ['kelp-data/warehouse', 'tern/queue']);
});

test('no plugin over 10 installs is an empty file, not an error', () => {
	assert.deepEqual(validateInstalls({ installs: {} }, listed), { plugins: {} });
});

test('an unlisted plugin fails the whole payload', () => {
	assert.throws(() => validateInstalls({ installs: { 'kelp-data/warehouse': '10+', 'someone/internal-billing': '50+' } }, listed), /someone\/internal-billing is not listed/);
});

test('a bucket outside the fixed set fails', () => {
	for (const bucket of ['9', '5+', '1000', 1000, null, '2k+', '10+ ']) {
		assert.throws(() => validateInstalls({ installs: { 'kelp-data/warehouse': bucket } }, listed), /is not one of 10\+, 50\+, 100\+, 500\+, 1k\+/, String(bucket));
	}
});

test('a malformed ID fails even when the listing somehow had it', () => {
	const odd = new Set(['../etc', 'Kelp-Data/Warehouse', 'kelp-data/warehouse/x']);
	for (const id of odd) assert.throws(() => validateInstalls({ installs: { [id]: '10+' } }, odd), /is not a plugin ID/);
});

test('anything beside installs, or a payload of the wrong shape, fails', () => {
	assert.throws(() => validateInstalls({ installs: {}, version: 2 }, listed), /unexpected keys: version/);
	assert.throws(() => validateInstalls({}, listed), /installs is missing/);
	assert.throws(() => validateInstalls({ installs: [] }, listed), /installs is missing or not an object/);
	assert.throws(() => validateInstalls([], listed), /not an object/);
	assert.throws(() => validateInstalls(null, listed), /not an object/);
});

test('a prototype key is refused', () => {
	const payload = JSON.parse('{"installs":{"__proto__":"10+"}}');
	assert.throws(() => validateInstalls(payload, listed), /is not a plugin ID/);
});
