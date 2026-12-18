// Checks the active install counts the telemetry service sends in a repository_dispatch before
// they are committed as community/installs.json. Counts only order and label the listing; they
// are never a sign of trust, and nothing here can list a plugin.

import { INSTALL_BUCKETS } from './community.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9-]{1,38}$/;
const MAX_PLUGINS = 10000;

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * Returns the file to commit, { plugins: { "<namespace>/<name>": "<bucket>" } } with its keys
 * sorted, from a dispatch's client_payload. listed is the set of plugin IDs the listing names.
 * Throws an Error listing every problem when anything in the payload is not exactly as expected.
 */
export function validateInstalls(payload, listed) {
	const problems = [];
	if (!isPlainObject(payload)) throw new Error('the payload is not an object');
	const extra = Object.keys(payload).filter((k) => k !== 'installs');
	if (extra.length) problems.push(`unexpected keys: ${extra.join(', ')}`);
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
		if (!ID_RE.test(id)) problems.push(`${JSON.stringify(id).slice(0, 100)} is not a plugin ID`);
		else if (!listed.has(id)) problems.push(`${id} is not listed`);
		if (typeof bucket !== 'string' || !Object.hasOwn(INSTALL_BUCKETS, bucket)) problems.push(`${JSON.stringify(id).slice(0, 100)}: ${JSON.stringify(bucket)?.slice(0, 20)} is not one of ${Object.keys(INSTALL_BUCKETS).join(', ')}`);
		plugins[id] = bucket;
	}
	if (problems.length) throw new Error(problems.join('\n'));
	return { plugins };
}
