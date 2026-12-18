// The crawler keeps going when one repository misbehaves, and no number of new repositories keeps a
// listed plugin from being checked. Run with: node --test scripts/test/crawl.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../lib/http.mjs';
import { createGitHub } from '../lib/github.mjs';
import { backoffUntil, crawl } from '../lib/crawl.mjs';
import { parseModeration } from '../lib/moderation.mjs';

const moderation = parseModeration('publishers: []\nplugins: {}\n');
const now = new Date('2026-12-18T12:00:00Z');
const OLD = '2020-01-01T00:00:00Z';
const b64 = (s) => Buffer.from(s).toString('base64');
const file = (path, text, size = text.length) => ({ type: 'file', encoding: 'base64', path, size, content: b64(text) });

function ghRepo(owner, ownerId, name, id, extra = {}) {
	return { full_name: `${owner}/${name}`, html_url: `https://github.com/${owner}/${name}`, id, owner: { login: owner, id: ownerId }, stargazers_count: 0, private: false, archived: false, disabled: false, created_at: '2025-01-01T00:00:00Z', ...extra };
}

/** A listed record, as build-community.mjs commits it. */
function listedRecord(repo, lastChecked = '2026-12-18T00:00:00Z') {
	return { repository: { id: repo.id, full_name: repo.full_name, owner_id: repo.owner.id }, last_checked: lastChecked, versions: [], status: { state: 'listed' } };
}

/**
 * A fake GitHub and GHCR. repos are what the search finds; byId answers /repositories/<id> as well;
 * accounts maps a login to its creation date (OLD when missing); images lists the full names whose
 * tags have an image. Every request is recorded in calls.
 */
function fake({ repos = [], byId = [], accounts = {}, images = [], tags = ['v1.0.0'], readme = () => file('README.md', '# Hi'), status = () => null } = {}) {
	const calls = [];
	const all = [...repos, ...byId];
	const fetch = async (url, init = {}) => {
		calls.push(url);
		const head = init.method === 'HEAD';
		const j = (body, s = 200, headers = {}) => new Response(head || body === undefined ? null : JSON.stringify(body), { status: s, headers });
		const forced = status(url);
		if (forced) return j({}, forced);
		let m;
		if (/\/search\/repositories/.test(url)) return j({ items: repos });
		if ((m = /\/repositories\/(\d+)$/.exec(url))) {
			const r = all.find((x) => x.id === Number(m[1]));
			return r ? j(r) : j({}, 404);
		}
		if ((m = /\/users\/([^/]+)$/.exec(url))) {
			const owner = all.find((x) => x.owner.login === m[1])?.owner;
			return owner ? j({ login: owner.login, id: owner.id, created_at: accounts[owner.login] ?? OLD }) : j({}, 404);
		}
		if ((m = /\/repos\/([^/]+\/[^/]+)\/tags\?/.exec(url))) return j((typeof tags === 'function' ? tags(m[1]) : tags).map((name) => ({ name })));
		if (/marmot-plugin\.yaml/.test(url)) return j(file('marmot-plugin.yaml', 'name: x\n'));
		if ((m = /\/repos\/([^/]+\/[^/]+)\/readme/.exec(url))) return j(readme(m[1]));
		if ((m = /^https:\/\/ghcr\.io\/v2\/(.+)\/manifests\//.exec(url))) {
			const has = images.some((n) => n.toLowerCase() === m[1]);
			return has ? j(undefined, 200, { 'docker-content-digest': 'sha256:' + 'a'.repeat(64) }) : j(undefined, 404);
		}
		return j({}, 404);
	};
	return { fetch, calls };
}

async function run(f, opts = {}) {
	const client = createClient({ fetch: f.fetch, sleep: async () => {}, budget: opts.budget ?? 400 });
	const out = await crawl({ github: createGitHub({ client }), client, moderation, now, ...opts });
	return { out, client };
}

test('a README larger than the limit is left out and the crawl carries on', async () => {
	const good = ghRepo('good', 1, 'p', 10);
	const evil = ghRepo('evil', 2, 'p', 20);
	const f = fake({ repos: [good, evil], images: ['good/p', 'evil/p'], readme: (name) => (name === 'evil/p' ? file('README.md', '', 300_000) : file('README.md', '# Hi')) });
	const { out } = await run(f);
	assert.equal(out.incomplete, null);
	assert.deepEqual(out.repositories.map((r) => [r.repository.full_name, r.readme?.text ?? null]).sort(), [['evil/p', null], ['good/p', '# Hi']]);
	assert.equal(out.repositories.find((r) => r.repository.id === 20).releases.length, 1);
});

test('a repository that cannot be read is recorded as skipped and the next one is still crawled', async () => {
	const broken = ghRepo('broken', 1, 'p', 10);
	const good = ghRepo('good', 2, 'p', 20);
	const f = fake({ repos: [broken, good], images: ['good/p'], status: (url) => (url.includes('/repos/broken/p/tags') ? 400 : null) });
	const { out } = await run(f);
	assert.equal(out.incomplete, null);
	assert.deepEqual(out.repositories.map((r) => r.repository.full_name), ['good/p']);
	assert.match(out.skipped.find((s) => s.repository === 'broken/p').reason, /^could not be read: GitHub .*: 400$/);
	assert.ok(out.state.repositories[10].last_checked, 'a skipped repository still moves to the back of the queue');
});

test('one repository may make only perRepoRequests requests', async () => {
	const greedy = ghRepo('greedy', 1, 'p', 10, { created_at: '2024-01-01T00:00:00Z' });
	const good = ghRepo('good', 2, 'p', 20);
	// greedy/p needs 8 requests (tags, a manifest and an image per tag, a README); good/p needs 4.
	const f = fake({ repos: [greedy, good], tags: (name) => (name === 'greedy/p' ? ['v3.0.0', 'v2.0.0', 'v1.0.0'] : ['v1.0.0']), images: ['good/p'] });
	const { out } = await run(f, { perRepoRequests: 5 });
	assert.match(out.skipped.find((s) => s.repository === 'greedy/p').reason, /used its 5 requests/);
	assert.ok(out.repositories.some((r) => r.repository.full_name === 'good/p'));
});

// Fifty image-less repositories from five owners used to spend the whole budget before a listed
// plugin was reached, every run.
test('repositories with tags but no image never keep a listed plugin from being checked', async () => {
	const good = ghRepo('good', 1, 'p', 1);
	const flood = [];
	for (let o = 0; o < 5; o++) for (let i = 0; i < 10; i++) flood.push(ghRepo(`evil${o}`, 100 + o, `p${i}`, 1000 + o * 10 + i));
	const f = fake({ repos: flood, byId: [good], tags: ['v3.0.0', 'v2.0.0', 'v1.0.0'], images: ['good/p'] });
	const records = [listedRecord(good)];
	let state = {};
	const requests = [];
	for (let n = 1; n <= 3; n++) {
		const { out, client } = await run(f, { records, state, now: new Date(now.getTime() + (n - 1) * 3600_000) });
		assert.equal(out.repositories[0]?.repository.id, 1, `run ${n}: the listed plugin is checked first`);
		state = out.state;
		requests.push(client.state.used);
	}
	// Each flooding repository failed to show an image and now waits, so later runs cost far less.
	assert.ok(Object.values(state.repositories).filter((s) => s.next_check).length >= 40);
	assert.ok(requests[2] < requests[0] / 4, `requests per run: ${requests}`);
});

test('a listed plugin is read by its repository ID even when the search no longer finds it', async () => {
	const listed = ghRepo('kelp-data', 4411, 'warehouse', 812345);
	const f = fake({ repos: [], byId: [listed], images: ['kelp-data/warehouse'] });
	const { out } = await run(f, { records: [listedRecord(listed)] });
	assert.deepEqual(out.repositories.map((r) => r.repository.id), [812345]);
	assert.ok(f.calls.some((u) => u.endsWith('/repositories/812345')));
});

test('every repository takes its turn: the one checked longest ago goes first', async () => {
	const a = ghRepo('a', 1, 'p', 10);
	const b = ghRepo('b', 2, 'p', 20);
	const f = fake({ repos: [a, b], images: ['a/p', 'b/p'] });
	let state = {};
	const order = [];
	for (let n = 0; n < 4; n++) {
		const { out } = await run(f, { state, maxNewOwners: 1, now: new Date(now.getTime() + n * 3600_000) });
		order.push(out.repositories.map((r) => r.repository.full_name).join());
		state = out.state;
	}
	assert.deepEqual(order, ['a/p', 'b/p', 'a/p', 'b/p']);
});

test('new publishers: accounts under 30 days old wait, and at most maxNewOwners are taken in a run', async () => {
	const repos = [ghRepo('young', 1, 'p', 10), ...Array.from({ length: 7 }, (_, i) => ghRepo(`o${i}`, 100 + i, 'p', 100 + i))];
	const f = fake({ repos, accounts: { young: '2026-12-10T00:00:00Z' }, images: repos.map((r) => r.full_name) });
	const { out } = await run(f);
	assert.match(out.skipped.find((s) => s.repository === 'young/p').reason, /less than 30 days old/);
	assert.equal(out.repositories.length, 5);
	assert.equal(out.skipped.filter((s) => /more than 5 new publishers/.test(s.reason)).length, 2);
	assert.equal(out.state.owners[1].created_at, '2026-12-10T00:00:00Z', 'an account is looked up once');
});

test('an account answer for another owner ID is not taken as the owner', async () => {
	const repo = ghRepo('renamed', 1, 'p', 10);
	const f = fake({ repos: [repo] });
	const real = f.fetch;
	f.fetch = async (url, init) => (url.endsWith('/users/renamed') ? new Response(JSON.stringify({ login: 'renamed', id: 999, created_at: OLD })) : real(url, init));
	const { out } = await run(f);
	assert.deepEqual(out.repositories, []);
	assert.match(out.skipped[0].reason, /less than 30 days old/);
});

test('an owner with a listed plugin is not a new publisher, but still keeps to perOwner', async () => {
	const listed = ghRepo('kelp-data', 4411, 'warehouse', 1);
	const more = Array.from({ length: 4 }, (_, i) => ghRepo('kelp-data', 4411, `p${i}`, 10 + i));
	const f = fake({ repos: more, byId: [listed], images: [], tags: [] });
	const { out } = await run(f, { records: [listedRecord(listed)], perOwner: 2, maxNewOwners: 0 });
	assert.equal(out.repositories.length, 3);
	assert.ok(!f.calls.some((u) => u.includes('/users/')));
});

test('the wait for an image doubles each time, up to a week', () => {
	const hours = (n) => (Date.parse(backoffUntil(now, n)) - now.getTime()) / 3600_000;
	assert.deepEqual([1, 2, 3, 4].map(hours), [1, 2, 4, 8]);
	assert.equal(hours(20), 7 * 24);
});

test('the state keeps only repositories that can come back', async () => {
	const a = ghRepo('a', 1, 'p', 10);
	const f = fake({ repos: [a], images: ['a/p'] });
	const state = { repositories: { 10: { last_checked: '2026-12-01T00:00:00Z', owner_id: 1 }, 99: { last_checked: '2026-01-01T00:00:00Z', owner_id: 9 } }, owners: { 1: { created_at: OLD }, 9: { created_at: OLD } } };
	const { out } = await run(f, { state });
	assert.deepEqual(Object.keys(out.state.repositories), ['10']);
	assert.deepEqual(Object.keys(out.state.owners), ['1']);
});
