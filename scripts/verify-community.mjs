// Checks every release crawl-community.mjs found with `marmot plugins check-release --json` and writes
// build/community/verified.json for build-community.mjs. Three static checks, the same Marmot runs
// before it installs a plugin: the manifest, the signature and its identity, and the permissions
// each binary embeds. No plugin binary is ever run.
//
// Usage:
//   node scripts/verify-community.mjs
//   MARMOT_BIN=./marmot COMMUNITY_MAX_CHECKS=20 node scripts/verify-community.mjs
//   MARMOT_CHECK_ARGS="--trusted-root root.json" node scripts/verify-community.mjs   # a private Sigstore, for tests

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { marmotRunner, verifyRelease } from './lib/verify.mjs';
import { readJSON, readRecords, writeJSON } from './lib/files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const maxChecks = Number(env.COMMUNITY_MAX_CHECKS ?? 20);
// Far above any plugin seen and far below what would fill a runner's disk.
const maxBinaryBytes = Number(env.COMMUNITY_MAX_BINARY_BYTES ?? 256 * 1024 * 1024);

const crawl = readJSON(resolve(root, 'build', 'community', 'crawl.json'), null);
if (!crawl) {
	console.error('No build/community/crawl.json; run crawl-community.mjs first');
	process.exit(1);
}
const records = new Map(readRecords(resolve(root, 'community')).map((r) => [r.repository.id, r]));
const run = marmotRunner({ bin: env.MARMOT_BIN || 'marmot', extraArgs: (env.MARMOT_CHECK_ARGS ?? '').split(/\s+/).filter(Boolean) });

const verified = [];
let checks = 0;
for (const repo of crawl.repositories) {
	const record = records.get(repo.repository.id);
	let workflow = record?.identity?.signer_workflow ?? null;
	// Oldest first, so the first release fixes the signing workflow the later ones are held to.
	for (const release of [...repo.releases].reverse()) {
		if (checks >= maxChecks) break;
		checks++;
		const attempts = record?.versions?.find((v) => v.version === release.version)?.attempts ?? 0;
		const result = await verifyRelease({ run, repo: repo.repository, oci: repo.oci, release, workflow, maxBinaryBytes, attempts });
		workflow ??= result.workflow && result.checks.signature === 'pass' ? result.workflow : null;
		verified.push({ repository_id: repo.repository.id, result });
		const state = result.checks.manifest === 'pending' ? 'pending' : result.problems.length ? `failed: ${result.problems.map((p) => p.code).join(', ')}` : 'passed';
		console.log(`${repo.repository.full_name} ${release.version}: ${state}`);
	}
}
writeJSON(resolve(root, 'build', 'community', 'verified.json'), verified);
console.log(`Checked ${checks} release${checks === 1 ? '' : 's'}${checks >= maxChecks ? ' (the limit for one run; the rest wait for the next)' : ''}`);
