// The crawler keeps going when one repository misbehaves, and no number of new repositories keeps a
// listed plugin from being checked. Run with: node --test scripts/test/crawl.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../lib/http.mjs';
import { createGitHub } from '../lib/github.mjs';
import { backOffClashes, backoffUntil, crawl, deferInState } from '../lib/crawl.mjs';
import { verifyCrawl } from '../lib/verify.mjs';
import { buildCommunity } from '../lib/community.mjs';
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
	const { budget, ...rest } = opts;
	const out = await crawl({ github: createGitHub({ client }), client, moderation, now, ...rest });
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

// ---- fairness across the crawl and the checks ----------------------------------------------------

/**
 * Listed plugins o1/p ... oN/p, each with v1.0.0 listed, and the victim, listed last, with a new
 * v2.0.0 to check. tagsFor(n, run) gives the noisy repositories' tags on each run; their tags have no
 * marmot-plugin.yaml, so every one fails.
 */
function starveSetup(noisy, tagsFor) {
	const D = 'sha256:' + 'a'.repeat(64);
	const repos = Array.from({ length: noisy + 1 }, (_, i) => ghRepo(`o${i + 1}`, 100 + i + 1, 'p', i + 1));
	const victim = repos.at(-1);
	const passedV = { version: '1.0.0', digest: D, released: '2026-01-01T00:00:00Z', checks: { manifest: 'pass', signature: 'pass', permissions: 'pass' }, problems: [], warnings: [] };
	const records = repos.map((r) => ({ namespace: r.owner.login, name: 'pp', display_name: 'pp', description: '', category: null, icon: null, tier: 'community', repository: { id: r.id, full_name: r.full_name, owner_id: r.owner.id, url: r.html_url, stars: 0 }, publisher: {}, oci: `ghcr.io/${r.full_name}`, identity: { issuer: 'x', signer_workflow: '.github/workflows/release.yml', source_repository: r.full_name }, first_listed: '2026-01-01T00:00:00Z', last_checked: '2026-12-01T00:00:00Z', readme_ref: null, versions: [structuredClone(passedV)], status: { state: 'listed', problems: [], warnings: [], new_publisher: false } }));
	const box = { run: 0 };
	const fetch = async (url, init = {}) => {
		const head = init.method === 'HEAD';
		const j = (body, s = 200, h = {}) => new Response(head || body === undefined ? null : JSON.stringify(body), { status: s, headers: h });
		let m;
		if (/search\/repositories/.test(url)) return j({ items: [] });
		if ((m = /\/repositories\/(\d+)$/.exec(url))) return j(repos.find((r) => r.id === Number(m[1])));
		if ((m = /\/repos\/o(\d+)\/p\/tags/.exec(url))) return j((Number(m[1]) === victim.id ? ['v2.0.0', 'v1.0.0'] : tagsFor(Number(m[1]), box.run)).map((name) => ({ name })));
		if ((m = /\/repos\/o(\d+)\/p\/contents\/marmot-plugin/.exec(url))) return Number(m[1]) === victim.id ? j(file('marmot-plugin.yaml', 'name: pp\n')) : j({}, 404);
		if (/readme/.test(url)) return j({}, 404);
		if (/ghcr\.io/.test(url)) return j(undefined, 200, { 'docker-content-digest': D });
		return j({}, 404);
	};
	return { fetch, records, victim, box };
}

/** One hourly run as community.yaml does it: crawl, check, record the deferred, build. */
async function hourly({ fetch, records, state, at, maxChecks = 20 }) {
	const client = createClient({ fetch, sleep: async () => {}, budget: 400 });
	const { state: crawled, ...c } = await crawl({ github: createGitHub({ client }), client, moderation, records, state, now: at });
	const run = async () => ({ checks: { manifest: 'pass', signature: 'pass', permissions: 'pass' }, problems: [], name: 'pp', version: '2.0.0', signature: { workflow: '.github/workflows/release.yml' } });
	const { verified, deferred } = await verifyCrawl({ crawl: c, records: new Map(records.map((r) => [r.repository.id, r])), run, maxChecks, maxBinaryBytes: 1 });
	const out = buildCommunity({ records, crawl: c, verified, moderation, now: at });
	return { records: out.records, state: deferInState(crawled, c, deferred), verified };
}

// Seven listed plugins with three failing tags each used to take all 20 checks every run, ahead of a
// listed plugin's new release, for ever.
test('failing tags of other listed plugins never keep a new release from being checked', async () => {
	const s = starveSetup(7, () => ['v9.0.2', 'v9.0.1', 'v9.0.0', 'v1.0.0']);
	let { records } = s;
	let state = {};
	const victimVersions = [];
	for (let n = 0; n < 3; n++) {
		({ records, state } = await hourly({ fetch: s.fetch, records, state, at: new Date(now.getTime() + n * 3600_000) }));
		victimVersions.push(records.find((r) => r.repository.id === s.victim.id).versions.map((v) => v.version).join());
	}
	assert.equal(victimVersions[1], '1.0.0,2.0.0', `victim versions per run: ${victimVersions.join(' | ')}`);
});

// Seven listed plugins tagging three new failing versions every hour still fill each run's checks;
// the victim, whose release was not reached, keeps its place at the front of the queue.
test('a repository whose releases were not all checked is first in the next run', async () => {
	const s = starveSetup(7, (_, run) => [`v9.${run}.2`, `v9.${run}.1`, `v9.${run}.0`, 'v1.0.0']);
	let { records } = s;
	let state = {};
	let listedAt = null;
	for (let n = 0; n < 3 && listedAt === null; n++) {
		s.box.run = n;
		({ records, state } = await hourly({ fetch: s.fetch, records, state, at: new Date(now.getTime() + n * 3600_000) }));
		if (records.find((r) => r.repository.id === s.victim.id).versions.some((v) => v.version === '2.0.0')) listedAt = n;
	}
	assert.equal(listedAt, 1);
});

test('the crawl state puts back only the repositories whose releases were not all checked', () => {
	const state = { repositories: { 1: { last_checked: '2026-12-18T12:00:00Z' }, 2: { last_checked: '2026-12-18T12:00:00Z' } } };
	const crawled = { repositories: [{ repository: { id: 1 }, checked_before: '2026-12-01T00:00:00Z' }, { repository: { id: 2 }, checked_before: '2026-12-02T00:00:00Z' }] };
	assert.deepEqual(deferInState(state, crawled, [2]).repositories, { 1: { last_checked: '2026-12-18T12:00:00Z' }, 2: { last_checked: '2026-12-02T00:00:00Z' } });
});

test('a listed plugin whose new tags have no image waits too, and is not read while it waits', async () => {
	const listed = ghRepo('kelp', 1, 'p', 1);
	const f = fake({ byId: [listed], tags: ['v2.0.0'], images: [] });
	const records = [listedRecord(listed)];
	const first = await run(f, { records });
	assert.ok(first.out.state.repositories[1].next_check);
	f.calls.length = 0;
	const second = await run(f, { records, state: first.out.state, now: new Date(now.getTime() + 30 * 60_000) });
	assert.deepEqual(f.calls.filter((u) => !u.includes('/search/')), []);
	assert.match(second.out.skipped[0].reason, /next checked after/);
});

// ---- budget for new repositories ----------------------------------------------------------------

/** count listed plugins, each with three tags whose image is not there yet, and one new repository the search finds. */
function searchSetup(count) {
	const listed = Array.from({ length: count }, (_, i) => ghRepo(`o${i + 1}`, 100_000 + i + 1, 'p', i + 1));
	const fresh = ghRepo('fresh', 999_999, 'p', 999_999);
	const f = fake({ repos: [fresh], byId: listed, tags: (name) => (name === 'fresh/p' ? ['v1.0.0'] : ['v9.0.2', 'v9.0.1', 'v9.0.0']), images: ['fresh/p'] });
	return { f, fresh, records: listed.map((r) => listedRecord(r, '2026-12-01T00:00:00Z')) };
}

// Fifty listed plugins whose tags have no image used to spend the whole budget, so the search never ran.
test('listed plugins never use up the budget the search needs', async () => {
	const { f, fresh, records } = searchSetup(50);
	let state = {};
	for (let n = 0; n < 3; n++) {
		const { out } = await run(f, { records, state, now: new Date(now.getTime() + n * 3600_000) });
		assert.ok(out.repositories.some((r) => r.repository.id === fresh.id), `run ${n}: the new repository is crawled`);
		state = out.state;
	}
});

test('listed plugins left over when pass one stops are first in the next run', async () => {
	const { f, records } = searchSetup(50);
	const { out: one } = await run(f, { records, budget: 100 });
	const visitedOne = new Set(one.repositories.map((r) => r.repository.id));
	assert.ok(visitedOne.size < 50);
	const { out: two } = await run(f, { records, budget: 100, state: one.state, now: new Date(now.getTime() + 600_000) });
	const firstTwo = two.repositories.find((r) => r.repository.id !== 999_999);
	assert.ok(!visitedOne.has(firstTwo.repository.id), 'the next run starts with one not read before');
});

// Repositories of young accounts, most recently updated, used to fill the 200 search places, and their
// waits were forgotten whenever the search missed them.
test('repositories of young accounts never take the places of established ones', async () => {
	const young = Array.from({ length: 300 }, (_, i) => ghRepo(`y${i}`, 10_000 + i, 'p', 10_000 + i));
	const good = ghRepo('good', 1, 'p', 1);
	const accounts = Object.fromEntries(young.map((r) => [r.owner.login, '2026-12-15T00:00:00Z']));
	const f = fake({ repos: [...young, good], accounts, images: ['good/p'] });
	// The search pages 100 at a time.
	const real = f.fetch;
	f.fetch = async (url, init) => {
		const m = /search\/repositories.*[?&]page=(\d+)/.exec(url);
		if (!m) return real(url, init);
		const all = [...young, good];
		return new Response(JSON.stringify({ items: all.slice((Number(m[1]) - 1) * 100, Number(m[1]) * 100) }));
	};
	let state = {};
	let found = null;
	for (let n = 0; n < 4 && found === null; n++) {
		const { out } = await run(f, { state, maxRepos: 200, now: new Date(now.getTime() + n * 3600_000) });
		if (out.repositories.some((r) => r.repository.id === 1)) found = n;
		state = out.state;
	}
	assert.notEqual(found, null, 'the established repository is crawled');
	// A young account's repository waits until the account is 30 days old, even when the search misses it.
	assert.equal(state.repositories[10_000].next_check, '2027-01-14T00:00:00.000Z');
	f.fetch = async (url, init) => (/search\/repositories/.test(url) ? new Response(JSON.stringify({ items: [] })) : real(url, init));
	const { out } = await run(f, { state, now: new Date(now.getTime() + 5 * 3600_000) });
	assert.ok(out.state.repositories[10_000]?.next_check, 'the wait is kept');
});

test('a wait for an image is kept when the search misses the repository', async () => {
	const a = ghRepo('a', 1, 'p', 10);
	const f = fake({ repos: [a], images: [] });
	const { out: one } = await run(f);
	assert.ok(one.state.repositories[10].next_check);
	const g = fake({ repos: [] });
	const { out: two } = await run(g, { state: one.state, now: new Date(now.getTime() + 60_000) });
	assert.equal(two.state.repositories[10]?.misses, 1);
});

// ---- requests and time --------------------------------------------------------------------------

test('three new releases fit the default per-repository cap when GitHub has to be asked twice', async () => {
	const repo = ghRepo('a', 1, 'p', 10);
	const f = fake({ repos: [repo], tags: ['v3.0.0', 'v2.0.0', 'v1.0.0'], images: ['a/p'] });
	const real = f.fetch;
	const failedOnce = new Set();
	f.fetch = async (url, init = {}) => {
		// GHCR asks for an anonymous token first, as it does for every public image.
		if (/ghcr\.io\/v2\//.test(url) && !init.headers?.authorization) return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://ghcr.io/token",service="ghcr.io"' } });
		if (/ghcr\.io\/token/.test(url)) return new Response(JSON.stringify({ token: 'anon' }));
		if (/marmot-plugin\.yaml/.test(url) && !failedOnce.has(url)) {
			failedOnce.add(url);
			return new Response('{}', { status: 502 });
		}
		return real(url, init);
	};
	const { out } = await run(f);
	assert.deepEqual(out.skipped, []);
	assert.equal(out.repositories[0].releases.filter((r) => r.digest).length, 3);
	assert.equal(out.repositories[0].readme?.text, '# Hi');
});

test('the crawl stops at its deadline and still returns its state', async () => {
	const repos = Array.from({ length: 5 }, (_, i) => ghRepo(`o${i}`, i + 1, 'p', i + 1));
	const f = fake({ repos, images: repos.map((r) => r.full_name) });
	let t = 0;
	const client = createClient({ fetch: f.fetch, sleep: async () => {}, now: () => t, deadline: 10 });
	const ticking = { ...client, request: async (url, init) => { t++; return client.request(url, init); } };
	const out = await crawl({ github: createGitHub({ client: ticking }), client: ticking, moderation, now });
	assert.match(out.incomplete, /time for this run is up/);
	assert.ok(out.repositories.length < 5);
	assert.ok(Object.keys(out.state.repositories).length > 0);
});

// ---- name clashes --------------------------------------------------------------------------------

test('a new repository turned away for a name another holds waits longer each time', () => {
	const clash = { repository: 'acme/b', repository_id: 400, path: 'acme/foo', held_by: 'acme/a', new: true };
	let state = { repositories: { 400: { last_checked: now.toISOString() }, 500: { last_checked: now.toISOString() } } };
	state = backOffClashes(state, [clash, { ...clash, repository_id: 500, new: false }], now);
	assert.equal(state.repositories[400].next_check, '2026-12-18T13:00:00.000Z');
	assert.equal(state.repositories[500].next_check, undefined, 'a repository with its own record is not held back');
	state = backOffClashes(state, [clash], now);
	assert.equal(state.repositories[400].next_check, '2026-12-18T14:00:00.000Z');
});

test('a listed plugin waits at most six hours, and not at all for tags with no marmot-plugin.yaml', async () => {
	const listed = ghRepo('kelp', 1, 'p', 1);
	const f = fake({ byId: [listed], tags: ['v2.0.0'], images: [] });
	const { out } = await run(f, { records: [listedRecord(listed)], state: { repositories: { 1: { misses: 9 } } } });
	assert.equal(out.state.repositories[1].next_check, '2026-12-18T18:00:00.000Z');
	const real = f.fetch;
	f.fetch = async (url, init) => (/marmot-plugin\.yaml/.test(url) ? new Response('{}', { status: 404 }) : real(url, init));
	const { out: none } = await run(f, { records: [listedRecord(listed)] });
	assert.equal(none.state.repositories[1].next_check, undefined);
});
