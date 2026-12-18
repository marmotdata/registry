// Reads the active install counts the Marmot telemetry service publishes and checks them before
// they are committed as community/installs.json. Counts only order and label the listing; they
// are never a sign of trust, and nothing here can list a plugin.

import { INSTALL_BUCKETS } from './community.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9-]{1,38}$/;
const MAX_PLUGINS = 10000;

/** Where the telemetry service serves the counts, refreshed once a day at 02:40 UTC. */
export const INSTALLS_URL = 'https://telemetry.marmotdata.io/v1/installs';
export const FETCH_TIMEOUT_MS = 30_000;
export const MAX_BYTES = 1 << 20;

/** Fetches url and parses it as JSON, refusing anything but a 200 within timeoutMs and maxBytes. */
export async function fetchInstalls(url = INSTALLS_URL, { fetcher = fetch, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
	const res = await fetcher(url, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
	if (res.status !== 200) throw new Error(`reading ${url}: ${res.status}`);
	const declared = Number(res.headers.get('content-length'));
	if (declared > maxBytes) throw new Error(`${url} is larger than ${maxBytes} bytes`);
	const reader = res.body.getReader();
	const chunks = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > maxBytes) {
			await reader.cancel();
			throw new Error(`${url} is larger than ${maxBytes} bytes`);
		}
		chunks.push(value);
	}
	return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * Returns the file to commit, { plugins: { "<namespace>/<name>": "<bucket>" } } with its keys
 * sorted, from what the telemetry service serves, { installs, generated_at }. listed is the set of
 * plugin IDs the listing names. A well-formed ID the listing no longer names, such as a plugin
 * delisted since the service last read the listing, is left out and passed to warn. Throws an
 * Error listing every problem when anything else in the payload is not exactly as expected.
 */
export function validateInstalls(payload, listed, { warn = () => {} } = {}) {
	const problems = [];
	if (!isPlainObject(payload)) throw new Error('the payload is not an object');
	const extra = Object.keys(payload).filter((k) => k !== 'installs' && k !== 'generated_at');
	if (extra.length) problems.push(`unexpected keys: ${extra.join(', ')}`);
	const at = payload.generated_at;
	if (at !== undefined && at !== null && (typeof at !== 'string' || Number.isNaN(Date.parse(at)))) problems.push('generated_at is not a date');
	const installs = payload.installs;
	if (!isPlainObject(installs)) {
		problems.push('installs is missing or not an object');
		throw new Error(problems.join('\n'));
	}
	const ids = Object.keys(installs);
	if (ids.length > MAX_PLUGINS) problems.push(`installs names ${ids.length} plugins, more than ${MAX_PLUGINS}`);
	const plugins = {};
	for (const id of ids.sort()) {
		const bucket = installs[id];
		const wellFormed = ID_RE.test(id);
		if (!wellFormed) problems.push(`${JSON.stringify(id).slice(0, 100)} is not a plugin ID`);
		if (typeof bucket !== 'string' || !Object.hasOwn(INSTALL_BUCKETS, bucket)) problems.push(`${JSON.stringify(id).slice(0, 100)}: ${JSON.stringify(bucket)?.slice(0, 20)} is not one of ${Object.keys(INSTALL_BUCKETS).join(', ')}`);
		else if (wellFormed && !listed.has(id)) {
			warn(`${id} is not listed; its count is left out`);
			continue;
		}
		plugins[id] = bucket;
	}
	if (problems.length) throw new Error(problems.join('\n'));
	return { plugins };
}
