import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchInstalls, INSTALLS_URL, validateInstalls } from '../lib/installs.mjs';

const listed = new Set(['kelp-data/warehouse', 'tern/queue']);

test('listed plugins with known buckets are taken, keys sorted', () => {
	const file = validateInstalls({ installs: { 'tern/queue': '1k+', 'kelp-data/warehouse': '10+' } }, listed);
	assert.deepEqual(file, { plugins: { 'kelp-data/warehouse': '10+', 'tern/queue': '1k+' } });
	assert.deepEqual(Object.keys(file.plugins), ['kelp-data/warehouse', 'tern/queue']);
});

test('no plugin over 10 installs is an empty file, not an error', () => {
	assert.deepEqual(validateInstalls({ installs: {} }, listed), { plugins: {} });
});

// A plugin delisted after the telemetry service read the listing used to fail the whole day's counts.
test('an unlisted plugin is left out with a warning and the rest are taken', () => {
	const warnings = [];
	const file = validateInstalls({ installs: { 'kelp-data/warehouse': '10+', 'someone/internal-billing': '50+' } }, listed, { warn: (m) => warnings.push(m) });
	assert.deepEqual(file, { plugins: { 'kelp-data/warehouse': '10+' } });
	assert.deepEqual(warnings, ['someone/internal-billing is not listed; its count is left out']);
});

test('an unlisted plugin with a bucket outside the fixed set still fails', () => {
	assert.throws(() => validateInstalls({ installs: { 'someone/internal-billing': '7' } }, listed), /is not one of/);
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

test('what the telemetry service serves, with its date, is taken', () => {
	assert.deepEqual(validateInstalls({ installs: { 'tern/queue': '50+' }, generated_at: '2026-12-19T02:40:00.000Z' }, listed), { plugins: { 'tern/queue': '50+' } });
	assert.deepEqual(validateInstalls({ installs: {}, generated_at: null }, listed), { plugins: {} });
	assert.throws(() => validateInstalls({ installs: {}, generated_at: 'yesterday' }, listed), /generated_at is not a date/);
	assert.throws(() => validateInstalls({ installs: {}, generated_at: 5 }, listed), /generated_at is not a date/);
});

const served = (body, init = {}) => async () => new Response(body, { status: 200, ...init });

test('the counts are read from the telemetry service with a timeout and no redirects', async () => {
	let seen;
	const fetcher = async (url, init) => {
		seen = { url, init };
		return new Response('{"installs":{},"generated_at":null}');
	};
	assert.equal(INSTALLS_URL, 'https://telemetry.marmotdata.io/v1/installs');
	assert.deepEqual(await fetchInstalls(undefined, { fetcher }), { installs: {}, generated_at: null });
	assert.equal(seen.url, INSTALLS_URL);
	assert.equal(seen.init.redirect, 'error');
	assert.ok(seen.init.signal instanceof AbortSignal);
});

test('anything but a 200 fails', async () => {
	await assert.rejects(fetchInstalls(INSTALLS_URL, { fetcher: served('{}', { status: 503 }) }), /503/);
	await assert.rejects(fetchInstalls(INSTALLS_URL, { fetcher: served('{}', { status: 204 }) }), /204/);
});

test('a body over the size cap fails, declared or not', async () => {
	await assert.rejects(fetchInstalls(INSTALLS_URL, { fetcher: served('{}', { headers: { 'content-length': '2000' } }), maxBytes: 1000 }), /larger than 1000 bytes/);
	const big = JSON.stringify({ installs: {}, pad: 'x'.repeat(5000) });
	await assert.rejects(fetchInstalls(INSTALLS_URL, { fetcher: served(big), maxBytes: 1000 }), /larger than 1000 bytes/);
});

test('a service that does not answer in time fails', async () => {
	const fetcher = (url, init) =>
		new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
	await assert.rejects(fetchInstalls(INSTALLS_URL, { fetcher, timeoutMs: 20 }), { name: 'TimeoutError' });
});

test('a body that is not JSON fails', async () => {
	await assert.rejects(fetchInstalls(INSTALLS_URL, { fetcher: served('<html>') }), SyntaxError);
});
