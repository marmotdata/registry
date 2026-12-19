// Checks every release crawl-community.mjs found with `marmot plugins check-release --json` and writes
// build/community/verified.json for build-community.mjs. Three static checks, the same Marmot runs
// before it installs a plugin: the manifest, the signature and its identity, and the permissions
// each binary embeds. No plugin binary is ever run. A repository whose releases were not all checked
// goes back to its place in community/crawl-state.json, so it is first in the next run.
//
// Usage:
//   node scripts/verify-community.mjs
//   MARMOT_BIN=./marmot COMMUNITY_MAX_CHECKS=20 COMMUNITY_CHECK_TIMEOUT_SECONDS=90 node scripts/verify-community.mjs
//   MARMOT_CHECK_ARGS="--trusted-root root.json" node scripts/verify-community.mjs   # a private Sigstore, for tests

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { marmotRunner, verifyCrawl } from './lib/verify.mjs';
import { deferInState } from './lib/crawl.mjs';
import { readJSON, readRecords, writeJSON } from './lib/files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
// The check job's timeout allows for maxChecks checks of checkTimeoutSeconds each.
const maxChecks = Number(env.COMMUNITY_MAX_CHECKS ?? 20);
const checkTimeoutSeconds = Number(env.COMMUNITY_CHECK_TIMEOUT_SECONDS ?? 90);
// Far above any plugin seen and far below what would fill a runner's disk.
const maxBinaryBytes = Number(env.COMMUNITY_MAX_BINARY_BYTES ?? 256 * 1024 * 1024);

const crawl = readJSON(resolve(root, 'build', 'community', 'crawl.json'), null);
if (!crawl) {
	console.error('No build/community/crawl.json; run crawl-community.mjs first');
	process.exit(1);
}
const records = new Map(readRecords(resolve(root, 'community')).map((r) => [r.repository.id, r]));
const run = marmotRunner({ bin: env.MARMOT_BIN || 'marmot', extraArgs: (env.MARMOT_CHECK_ARGS ?? '').split(/\s+/).filter(Boolean), timeoutMs: checkTimeoutSeconds * 1000 });

const { verified, checks, deferred } = await verifyCrawl({ crawl, records, run, maxChecks, maxBinaryBytes, log: (m) => console.log(m) });
writeJSON(resolve(root, 'build', 'community', 'verified.json'), verified);
const statePath = resolve(root, 'community', 'crawl-state.json');
writeJSON(statePath, deferInState(readJSON(statePath, {}), crawl, deferred));
console.log(`Checked ${checks} release${checks === 1 ? '' : 's'}${checks >= maxChecks ? ' (the limit for one run; the rest wait for the next)' : ''}`);
