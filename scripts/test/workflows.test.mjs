// What the workflows that publish the site, the index and the community listing must keep: actions
// pinned by commit, permissions per job, and the untrusted community check kept apart. actionlint
// checks the rest. Run with: node --test scripts/test/workflows.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

const workflow = (name) => load(readFileSync(fileURLToPath(new URL(`../../.github/workflows/${name}`, import.meta.url)), 'utf8'));
const steps = (wf) => Object.values(wf.jobs).flatMap((j) => j.steps ?? []);

for (const name of ['pages.yaml', 'community.yaml', 'installs.yaml']) {
	test(`${name}: every action is pinned by commit, and every job names its own permissions`, () => {
		const wf = workflow(name);
		for (const s of steps(wf).filter((s) => s.uses)) assert.match(s.uses, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, s.uses);
		assert.deepEqual(wf.permissions, {});
		for (const [id, job] of Object.entries(wf.jobs)) assert.ok(job.permissions, `${name} job ${id} has no permissions`);
	});
}

test('pages.yaml: only the deploy job can write to Pages or ask for an OIDC token', () => {
	const { jobs } = workflow('pages.yaml');
	assert.deepEqual(jobs.deploy.permissions, { pages: 'write', 'id-token': 'write' });
	assert.deepEqual(jobs.build.permissions, { contents: 'read' });
	assert.deepEqual(jobs.index.permissions, { contents: 'write', packages: 'write' });
});

test('community.yaml: the check job keeps off the shared cache and its timeout covers the crawl and every check', () => {
	const { check } = workflow('community.yaml').jobs;
	const setupNode = check.steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
	assert.equal(setupNode.with.cache, '');
	const crawlMinutes = Number(check.env.COMMUNITY_CRAWL_SECONDS) / 60;
	const checksMinutes = (Number(check.env.COMMUNITY_MAX_CHECKS) * Number(check.env.COMMUNITY_CHECK_TIMEOUT_SECONDS)) / 60;
	assert.ok(crawlMinutes > 0, 'the crawl has a time limit');
	assert.ok(check['timeout-minutes'] >= crawlMinutes + checksMinutes + 10, `${check['timeout-minutes']} minutes for a ${crawlMinutes} minute crawl and ${checksMinutes} minutes of checks`);
});
