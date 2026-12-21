import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createClient, RateLimited } from '../lib/http.mjs';
import { createGitHub } from '../lib/github.mjs';
import { crawl } from '../lib/crawl.mjs';
import { marmotRunner, MAX_ATTEMPTS, MAX_DESCRIPTION, MAX_DISPLAY_NAME, MAX_PROBLEMS, MAX_PROBLEM_TEXT, validMarmotVersion, verifyCrawl, verifyRelease } from '../lib/verify.mjs';
import { buildCommunity, LISTING_VERSIONS, MAX_FAILING_VERSIONS, MAX_STATUS_PROBLEMS, MAX_STATUS_PROBLEM_TEXT, recordPath, summaryOf } from '../lib/community.mjs';
import { parseModeration } from '../lib/moderation.mjs';
import { buildIndex } from '../lib/index.mjs';

const MANIFEST = 'schema_version: 1\nname: warehouse\ndisplay_name: Warehouse\ndescription: Catalogs a warehouse\ncategory: warehouse\nicon: warehouse\nmarmot_version: ">=0.16.0"\npermissions:\n  network:\n    - host: api.warehouse.example\n      port: 443\n';
const DIGEST = (c) => 'sha256:' + c.repeat(64);
const REPO = { full_name: 'kelp-data/marmot-plugin-warehouse', url: 'https://github.com/kelp-data/marmot-plugin-warehouse', id: 812345, owner: 'kelp-data', owner_id: 4411, stars: 12, description: '' };
const OCI = 'ghcr.io/kelp-data/marmot-plugin-warehouse';
const emptyModeration = parseModeration('publishers: []\nplugins: {}\n');
const now = new Date('2026-12-18T12:00:00Z');

// ---- GitHub fake ---------------------------------------------------------------------------

function ghRepo(owner, ownerId, name, id, extra = {}) {
	return { full_name: `${owner}/${name}`, html_url: `https://github.com/${owner}/${name}`, id, owner: { login: owner, id: ownerId }, stargazers_count: 3, private: false, archived: false, disabled: false, description: 'd', ...extra };
}

function fakeFetch(routes, seen = []) {
	return async (url, init = {}) => {
		seen.push({ url, init });
		for (const [pattern, answer] of routes) {
			if (pattern.test(`${init.method ?? 'GET'} ${url}`)) {
				const a = typeof answer === 'function' ? answer(url, init) : answer;
				return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status ?? 200, headers: a.headers ?? {} });
			}
		}
		return new Response('{}', { status: 404 });
	};
}

const b64 = (s) => Buffer.from(s).toString('base64');
const fileBody = (path, text) => ({ body: { type: 'file', encoding: 'base64', path, size: text.length, content: b64(text) } });

/** Answers GET /users/<login> for each repository's owner with an account well over 30 days old. */
function accountRoute(repos) {
	const ids = new Map(repos.map((r) => [r.owner.login, r.owner.id]));
	return [/GET https:\/\/api\.github\.com\/users\//, (url) => ({ body: { login: url.split('/').pop(), id: ids.get(url.split('/').pop()), created_at: '2020-01-01T00:00:00Z' } })];
}

function standardRoutes(repos, { tags = ['v0.1.0', 'v0.2.0', 'latest'] } = {}) {
	return [
		[/GET https:\/\/api\.github\.com\/search\/repositories/, { body: { items: repos } }],
		accountRoute(repos),
		[/GET https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/tags/, { body: tags.map((name) => ({ name })) }],
		[/contents\/marmot-plugin\.yaml\?ref=v/, fileBody('marmot-plugin.yaml', MANIFEST)],
		[/\/readme\?ref=v/, fileBody('README.md', '# Warehouse\n<script>alert(1)</script>\n')],
		[/HEAD https:\/\/ghcr\.io\/v2\/.*\/manifests\/v0\.1\.0/, { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:x:pull"' } }],
		[/GET https:\/\/ghcr\.io\/token/, { body: { token: 'anon' } }],
		[/HEAD https:\/\/ghcr\.io\/v2\/.*\/manifests\/v0\.2\.0/, { headers: { 'docker-content-digest': DIGEST('2') } }]
	];
}

test('the crawler reads new tags, manifests, READMEs and digests, and works without a token', async () => {
	const seen = [];
	const client = createClient({ fetch: fakeFetch(standardRoutes([ghRepo('kelp-data', 4411, 'marmot-plugin-warehouse', 812345)]), seen), sleep: async () => {} });
	const out = await crawl({ github: createGitHub({ client }), client, moderation: emptyModeration });
	assert.equal(out.incomplete, null);
	assert.equal(out.repositories.length, 1);
	const r = out.repositories[0];
	assert.equal(r.oci, OCI);
	assert.deepEqual(r.releases.map((x) => [x.version, x.digest]), [['0.2.0', DIGEST('2')], ['0.1.0', null]]);
	assert.equal(r.releases[0].manifest, MANIFEST);
	assert.equal(r.readme.ref, 'v0.2.0');
	for (const call of seen.filter((c) => c.url.startsWith('https://api.github.com/'))) assert.equal(call.init.headers?.authorization, undefined, call.url);
});

test('the crawler sends GITHUB_TOKEN to GitHub only', async () => {
	const seen = [];
	const client = createClient({ fetch: fakeFetch(standardRoutes([ghRepo('kelp-data', 4411, 'marmot-plugin-warehouse', 812345)]), seen), sleep: async () => {} });
	await crawl({ github: createGitHub({ client, token: 'ghs_secret' }), client, moderation: emptyModeration });
	for (const call of seen) {
		const sent = call.init.headers?.authorization === 'Bearer ghs_secret';
		assert.equal(sent, call.url.startsWith('https://api.github.com/'), call.url);
	}
});

test('the crawler skips versions already checked', async () => {
	const client = createClient({ fetch: fakeFetch(standardRoutes([ghRepo('kelp-data', 4411, 'marmot-plugin-warehouse', 812345)])), sleep: async () => {} });
	const records = [{ repository: { id: 812345 }, last_checked: '2026-12-01T00:00:00Z', versions: [{ version: '0.2.0', digest: DIGEST('2'), checks: { manifest: 'pass' } }] }];
	const out = await crawl({ github: createGitHub({ client }), client, moderation: emptyModeration, records });
	assert.deepEqual(out.repositories[0].releases.map((x) => x.version), ['0.1.0']);
});

test('the crawler caps repositories per owner, skips blocked publishers and archived repositories', async () => {
	const repos = [
		...Array.from({ length: 5 }, (_, i) => ghRepo('spammer', 7, `marmot-plugin-s${i}`, 100 + i)),
		ghRepo('blocked', 99, 'marmot-plugin-b', 200),
		ghRepo('kelp-data', 4411, 'marmot-plugin-old', 300, { archived: true }),
		ghRepo('kelp-data', 4411, 'marmot-plugin-warehouse', 812345)
	];
	const client = createClient({ fetch: fakeFetch(standardRoutes(repos, { tags: [] })), sleep: async () => {} });
	const moderation = parseModeration('publishers:\n  - owner_id: 99\n    reason: Malware\n');
	const out = await crawl({ github: createGitHub({ client }), client, moderation, perOwner: 2 });
	const names = out.repositories.map((r) => r.repository.full_name);
	assert.equal(names.filter((n) => n.startsWith('spammer/')).length, 2);
	assert.ok(!names.includes('blocked/marmot-plugin-b'));
	assert.ok(!names.includes('kelp-data/marmot-plugin-old'));
	assert.ok(names.includes('kelp-data/marmot-plugin-warehouse'));
	assert.deepEqual(new Set(out.skipped.map((s) => s.reason)), new Set(['publisher blocked', 'archived', 'more than 2 repositories from one owner in a run']));
});

test('the crawler stops at its request budget and says so', async () => {
	const repos = Array.from({ length: 10 }, (_, i) => ghRepo(`o${i}`, i + 1, 'marmot-plugin-x', 500 + i));
	const client = createClient({ budget: 4, fetch: fakeFetch(standardRoutes(repos, { tags: [] })), sleep: async () => {} });
	// The owners' accounts were looked up on an earlier run, so each repository costs one request here.
	const state = { owners: Object.fromEntries(repos.map((r) => [r.owner.id, { created_at: '2020-01-01T00:00:00Z' }])) };
	const out = await crawl({ github: createGitHub({ client }), client, moderation: emptyModeration, state, maxNewOwners: 10 });
	assert.match(out.incomplete, /budget/);
	assert.equal(client.state.used, 4);
	assert.equal(out.repositories.length, 3);
});

test('the client waits out a short rate limit and gives up on a long one', async () => {
	let calls = 0;
	const waits = [];
	const short = createClient({
		fetch: async () => (++calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': '2' } }) : new Response('{}', { status: 200 })),
		sleep: async (ms) => waits.push(ms)
	});
	assert.equal((await short.request('https://api.github.com/x')).status, 200);
	assert.deepEqual(waits, [2000]);

	const long = createClient({
		fetch: async () => new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) } }),
		sleep: async () => {}
	});
	await assert.rejects(long.request('https://api.github.com/x'), RateLimited);
});

test('a registry token realm on another host is never followed', async () => {
	const seen = [];
	const routes = [
		[/GET https:\/\/api\.github\.com\/search/, { body: { items: [ghRepo('kelp-data', 4411, 'marmot-plugin-warehouse', 812345)] } }],
		accountRoute([ghRepo('kelp-data', 4411, 'marmot-plugin-warehouse', 812345)]),
		[/tags/, { body: [{ name: 'v0.1.0' }] }],
		[/contents\/marmot-plugin\.yaml/, fileBody('marmot-plugin.yaml', MANIFEST)],
		[/HEAD https:\/\/ghcr\.io/, { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://evil.example/token"' } }]
	];
	const client = createClient({ fetch: fakeFetch(routes, seen), sleep: async () => {} });
	const out = await crawl({ github: createGitHub({ client }), client, moderation: emptyModeration });
	assert.equal(out.repositories[0].releases[0].digest, null);
	assert.ok(!seen.some((c) => c.url.includes('evil.example')));
});

// ---- verify ------------------------------------------------------------------------------

function report(over = {}) {
	return {
		version: '0.2.0',
		digest: DIGEST('2'),
		name: 'warehouse',
		display_name: 'Warehouse',
		description: 'Catalogs a warehouse',
		marmot_version: '>=0.16.0',
		manifest: MANIFEST,
		permissions: { network: [{ host: 'api.warehouse.example', port: 443 }] },
		signature: { workflow: '.github/workflows/release.yml' },
		platforms: [{ os: 'linux', architecture: 'amd64' }],
		checks: { manifest: 'pass', signature: 'pass', permissions: 'pass' },
		problems: [],
		warnings: [],
		ok: true,
		...over
	};
}

const release = (v = '0.2.0', c = '2') => ({ version: v, tag: `v${v}`, manifest: MANIFEST, digest: DIGEST(c) });

test('verify calls marmot plugins check-release with the repository, its numeric IDs, the manifest at the tag and the size cap', async () => {
	let args;
	let manifestSeen;
	const run = async (a) => {
		args = a;
		manifestSeen = readFileSync(a[a.indexOf('--manifest') + 1], 'utf8');
		return report();
	};
	const result = await verifyRelease({ run, repo: REPO, oci: OCI, release: release(), workflow: '.github/workflows/release.yml', maxBinaryBytes: 1000 });
	assert.deepEqual(args.slice(0, 3), ['plugins', 'check-release', `${OCI}@${DIGEST('2')}`]);
	const flag = (f) => args[args.indexOf(f) + 1];
	assert.equal(flag('--repo'), REPO.full_name);
	assert.equal(flag('--owner-id'), '4411');
	assert.equal(flag('--repository-id'), '812345');
	assert.equal(flag('--max-binary-bytes'), '1000');
	assert.equal(flag('--workflow'), '.github/workflows/release.yml');
	assert.ok(args.includes('--json'));
	assert.equal(manifestSeen, MANIFEST);
	assert.equal(result.category, 'warehouse');
	assert.deepEqual(result.checks, { manifest: 'pass', signature: 'pass', permissions: 'pass' });
});

test('verify refuses names that could be read as flags', async () => {
	const run = async () => report();
	await assert.rejects(verifyRelease({ run, repo: { ...REPO, full_name: '--trusted-root/x' }, oci: OCI, release: release(), maxBinaryBytes: 1 }));
	await assert.rejects(verifyRelease({ run, repo: REPO, oci: '--plain-http', release: release(), maxBinaryBytes: 1 }));
});

test('an image that cannot be read stays pending, then fails after five runs', async () => {
	const run = async () => report({ problems: [{ code: 'image-unavailable', check: 'manifest', message: 'Could not read it.', fix: 'Push it.' }], checks: { manifest: 'fail', signature: 'skipped', permissions: 'skipped' } });
	const first = await verifyRelease({ run, repo: REPO, oci: OCI, release: release(), maxBinaryBytes: 1 });
	assert.equal(first.checks.manifest, 'pending');
	assert.equal(first.attempts, 1);
	const last = await verifyRelease({ run, repo: REPO, oci: OCI, release: release(), maxBinaryBytes: 1, attempts: 4 });
	assert.equal(last.checks.manifest, 'fail');
	assert.equal(last.problems[0].code, 'image-unavailable');
});

// ---- build ---------------------------------------------------------------------------------

const crawled = (releases, readme = { ref: 'v0.2.0', version: '0.2.0', text: '# Warehouse' }) => ({ repositories: [{ repository: REPO, oci: OCI, releases, readme }] });

// Each refusal marmot plugins check-release reports, as the brief for the registry names them.
const refusals = {
	'wrong SAN': { code: 'signature-identity', check: 'signature', message: 'Signed by a workflow of someone-else/marmot-plugin-warehouse, not of kelp-data/marmot-plugin-warehouse.', fix: 'Release from the plugin’s own repository.' },
	'branch-built signature': { code: 'signature-identity', check: 'signature', message: 'Signed by a workflow on refs/heads/main.', fix: 'Release from a tag such as v0.2.0.' },
	'mismatched repository ID': { code: 'signature-repository-id', check: 'signature', message: 'Signed by the repository with ID 999.', fix: 'Release from the original repository.' },
	unsigned: { code: 'signature-missing', check: 'signature', message: 'The image has no Sigstore signature stored beside it.', fix: 'Sign it.' },
	'oversized artifact': { code: 'artifact-too-large', check: 'permissions', message: 'The linux/amd64 binary is 300000000 bytes compressed.', fix: 'Make it smaller.' },
	'manifest and annotation mismatch': { code: 'permissions-mismatch', check: 'permissions', message: 'The linux/amd64 binary does not embed the marmot-plugin.yaml the image carries.', fix: 'Embed it.' },
	'manifest differs from the repository': { code: 'manifest-differs', check: 'manifest', message: 'The image carries another marmot-plugin.yaml.', fix: 'Release from the tag.' }
};

for (const [name, problem] of Object.entries(refusals)) {
	test(`a release refused for ${name} is never listed and its status says why`, async () => {
		const checks = { manifest: 'pass', signature: 'pass', permissions: 'pass', [problem.check]: 'fail' };
		const run = async () => report({ checks, problems: [problem], ok: false });
		const result = await verifyRelease({ run, repo: REPO, oci: OCI, release: release(), maxBinaryBytes: 1 });
		const out = buildCommunity({ crawl: crawled([release()]), verified: [{ repository_id: REPO.id, result }], moderation: emptyModeration, now });
		assert.deepEqual(out.listing, []);
		assert.equal(out.entries.size, 0);
		const status = out.statuses.get('kelp-data/warehouse');
		assert.equal(status.state, 'failing');
		assert.equal(status.releases[0].problems[0].code, problem.code);
		assert.ok(status.problems[0].startsWith(`${problem.code}: `));
	});
}

test('a status can be found from the repository, whatever its case', async () => {
	const run = async () => report({});
	const result = await verifyRelease({ run, repo: REPO, oci: OCI, release: release(), maxBinaryBytes: 1 });
	const out = buildCommunity({ crawl: crawled([release()]), verified: [{ repository_id: REPO.id, result }], moderation: emptyModeration, now });
	assert.deepEqual(out.repositories, { 'kelp-data/marmot-plugin-warehouse': 'kelp-data/warehouse' });
	assert.ok(out.statuses.has(out.repositories['kelp-data/marmot-plugin-warehouse']));
});

test('a lookalike name is listed with its warning, not blocked', async () => {
	const warning = { code: 'name-lookalike', message: 'The name postgresq is one letter away from the built-in plugin postgresql.', fix: 'Choose another name.' };
	const run = async () => report({ warnings: [warning] });
	const result = await verifyRelease({ run, repo: REPO, oci: OCI, release: release(), maxBinaryBytes: 1 });
	const out = buildCommunity({ crawl: crawled([release()]), verified: [{ repository_id: REPO.id, result }], moderation: emptyModeration, now });
	assert.equal(out.listing.length, 1);
	assert.deepEqual(out.entries.get('kelp-data/warehouse').status.warnings, [warning]);
});

async function listed() {
	const run = async (args) => report({ version: args[2].endsWith(DIGEST('1')) ? '0.1.0' : '0.2.0', digest: args[2].split('@')[1] });
	const verified = [];
	for (const r of [release('0.1.0', '1'), release('0.2.0', '2')]) verified.push({ repository_id: REPO.id, result: await verifyRelease({ run, repo: REPO, oci: OCI, release: r, maxBinaryBytes: 1 }) });
	return buildCommunity({ crawl: crawled([release('0.2.0', '2'), release('0.1.0', '1')]), verified, moderation: emptyModeration, now });
}

test('a passing release is listed in the shape Marmot reads', async () => {
	const out = await listed();
	const entry = out.listing[0];
	assert.equal(entry.namespace, 'kelp-data');
	assert.equal(entry.name, 'warehouse');
	assert.equal(entry.tier, 'community');
	assert.deepEqual(entry.repository, { url: REPO.url, full_name: REPO.full_name, id: 812345, owner_id: 4411, stars: 12 });
	assert.deepEqual(entry.identity, { issuer: 'https://token.actions.githubusercontent.com', signer_workflow: '.github/workflows/release.yml', source_repository: REPO.full_name });
	assert.deepEqual(entry.versions.map((v) => [v.version, v.digest]), [['0.1.0', DIGEST('1')], ['0.2.0', DIGEST('2')]]);
	assert.equal(entry.status.state, 'listed');
	assert.equal(entry.status.new_publisher, true);
	assert.deepEqual(entry.status.problems, []);
	assert.equal(entry.first_listed, now.toISOString());
	assert.equal(entry.installs, null);
	assert.ok(entry.rank > 0);
	assert.equal(out.readmes.get('kelp-data/warehouse'), '# Warehouse');
	assert.deepEqual(summaryOf(out.entries.get('kelp-data/warehouse')), entry);
});

test('the listing is a summary: permissions, checks, warnings and the publisher stay in the entry', async () => {
	const out = await listed();
	const summary = out.listing[0];
	const entry = out.entries.get('kelp-data/warehouse');
	assert.deepEqual(Object.keys(summary.versions[0]).sort(), ['digest', 'marmot_version', 'released', 'version']);
	assert.equal(summary.publisher, undefined);
	assert.equal(summary.status.warnings, undefined);
	assert.ok(entry.versions[0].permissions && entry.versions[0].checks && entry.publisher);
});

test('display names and descriptions are cut at verify time, and so is a repository description used instead', async () => {
	const run = async () => report({ display_name: 'N'.repeat(500), description: 'd'.repeat(10_000) });
	const result = await verifyRelease({ run, repo: REPO, oci: OCI, release: release(), maxBinaryBytes: 1 });
	assert.equal([...result.display_name].length, MAX_DISPLAY_NAME);
	assert.equal([...result.description].length, MAX_DESCRIPTION);
	assert.ok(result.description.endsWith('…'));
	const short = await verifyRelease({ run: async () => report({ display_name: '  Warehouse ' }), repo: REPO, oci: OCI, release: release(), maxBinaryBytes: 1 });
	assert.equal(short.display_name, 'Warehouse');

	const noDescription = await verifyRelease({ run: async () => report({ description: '' }), repo: REPO, oci: OCI, release: release(), maxBinaryBytes: 1 });
	const out = buildCommunity({ crawl: { repositories: [{ repository: { ...REPO, description: 'r'.repeat(1000) }, oci: OCI, releases: [], readme: null }] }, verified: [{ repository_id: REPO.id, result: noDescription }], moderation: emptyModeration, now });
	assert.equal([...out.listing[0].description].length, MAX_DESCRIPTION);
});

test('a moved tag keeps the listed digest and is reported', async () => {
	const first = await listed();
	const run = async () => report({ digest: DIGEST('9') });
	const result = await verifyRelease({ run, repo: REPO, oci: OCI, release: release('0.2.0', '9'), maxBinaryBytes: 1 });
	const out = buildCommunity({ records: first.records, crawl: crawled([release('0.2.0', '9')]), verified: [{ repository_id: REPO.id, result }], moderation: emptyModeration, now });
	assert.equal(out.listing[0].versions.at(-1).digest, DIGEST('2'));
	assert.match(out.listing[0].status.problems.join(), /^version-moved: /);
});

test('a later release signed by another workflow is refused', async () => {
	const first = await listed();
	const run = async () => report({ version: '0.3.0', digest: DIGEST('3'), signature: { workflow: '.github/workflows/other.yml' } });
	const result = await verifyRelease({ run, repo: REPO, oci: OCI, release: release('0.3.0', '3'), maxBinaryBytes: 1 });
	const out = buildCommunity({ records: first.records, crawl: crawled([release('0.3.0', '3')]), verified: [{ repository_id: REPO.id, result }], moderation: emptyModeration, now });
	assert.equal(out.listing[0].latest_version, '0.2.0');
	assert.match(out.statuses.get('kelp-data/warehouse').problems[0], /^signature-identity: /);
});

test('moderation delists, yanks and blocks publishers', async () => {
	const first = await listed();
	const yank = parseModeration(`plugins:\n  kelp-data/warehouse:\n    yanked:\n      - version: 0.2.0\n        digest: ${DIGEST('2')}\n        block: true\n        reason: Steals tokens\n`);
	let out = buildCommunity({ records: first.records, moderation: yank, now });
	assert.equal(out.listing[0].latest_version, '0.1.0');
	assert.equal(out.statuses.get('kelp-data/warehouse').releases[0].state, 'yanked');
	// The plugin page's Versions tab reads each release's date and platforms from the status, yanked ones included.
	const yankedRelease = out.statuses.get('kelp-data/warehouse').releases[0];
	const listedVersion = first.records[0].versions.find((v) => v.version === '0.2.0');
	assert.equal(yankedRelease.released, listedVersion.released);
	assert.deepEqual(yankedRelease.platforms, listedVersion.platforms);

	out = buildCommunity({ records: first.records, moderation: parseModeration('plugins:\n  kelp-data/warehouse:\n    delisted: true\n    reason: Abandoned\n'), now });
	assert.deepEqual(out.listing, []);
	assert.equal(out.entries.get('kelp-data/warehouse').status.state, 'delisted');
	assert.equal(out.statuses.get('kelp-data/warehouse').reason, 'Abandoned');

	out = buildCommunity({ records: first.records, moderation: parseModeration('publishers:\n  - owner_id: 4411\n    reason: Malware\n'), now });
	assert.deepEqual(out.records, []);
	assert.deepEqual(out.removed, ['kelp-data/warehouse']);
	assert.equal(out.statuses.size, 0);
});

test('a publisher stops being new 30 days after its first listing, and installs and stars rank', async () => {
	const first = await listed();
	const later = new Date(now.getTime() + 31 * 86400_000);
	const out = buildCommunity({ records: first.records, moderation: emptyModeration, installs: { 'kelp-data/warehouse': '100+' }, now: later });
	assert.equal(out.listing[0].status.new_publisher, false);
	assert.equal(out.listing[0].installs, '100+');
	assert.ok(out.listing[0].rank > first.listing[0].rank);
});

test('no community entry ever enters the plugins the signed index vouches for', async () => {
	const first = await listed();
	// Even if someone copied the listing into plugins.yaml by hand, as the most direct mistake.
	const src = { plugins: first.listing.map((e) => ({ namespace: e.namespace, name: `${e.namespace}/${e.name}`, official: true, versions: e.versions })) };
	src.plugins.push(...first.listing.map((e) => ({ namespace: e.namespace, name: e.name, official: true, versions: e.versions })));
	const index = buildIndex({ src, moderation: emptyModeration, now });
	assert.deepEqual(index.plugins, {});
});

// ---- name clashes ----------------------------------------------------------------------------

const clashRepo = (name, id) => ({ full_name: `acme/${name}`, url: `https://github.com/acme/${name}`, id, owner: 'acme', owner_id: 7, stars: 0 });
const clashResult = (version, c, workflow) => ({ version, digest: DIGEST(c), name: 'foo', display_name: 'Foo', checks: { manifest: 'pass', signature: 'pass', permissions: 'pass' }, problems: [], warnings: [], workflow });
const clashCrawl = (...repos) => ({ repositories: repos.map((r) => ({ repository: r, oci: `ghcr.io/${r.full_name}`, releases: [], readme: null })) });
/** What build-community.mjs writes: one file per path, the last record for a path winning. */
const written = (records) => new Map(records.map((r) => [`${r.namespace}/${r.name}`, r]));

// A second repository of the same owner publishing the same name used to overwrite the listed record.
test('a second repository naming a listed plugin never takes its path, and first_listed is kept', () => {
	const a = clashRepo('a', 500);
	const b = clashRepo('b', 400);
	let out = buildCommunity({ crawl: clashCrawl(a), verified: [{ repository_id: 500, result: clashResult('1.0.0', 'a', '.github/workflows/release.yml') }], moderation: emptyModeration, now: new Date('2026-11-01') });
	const firstListed = out.listing[0].first_listed;

	out = buildCommunity({ records: [...written(out.records).values()], crawl: clashCrawl(b), verified: [{ repository_id: 400, result: clashResult('0.1.0', 'b', '.github/workflows/evil.yml') }], moderation: emptyModeration, now: new Date('2026-12-01') });
	assert.equal(out.records.length, 1);
	assert.equal(written(out.records).get('acme/foo').repository.full_name, 'acme/a');
	assert.deepEqual(out.clashes, [{ repository: 'acme/b', repository_id: 400, path: 'acme/foo', held_by: 'acme/a', new: true }]);

	out = buildCommunity({ records: [...written(out.records).values()], crawl: clashCrawl(a, b), verified: [{ repository_id: 500, result: clashResult('1.0.0', 'a', '.github/workflows/release.yml') }, { repository_id: 400, result: clashResult('0.2.0', 'b', '.github/workflows/evil.yml') }], moderation: emptyModeration, now: new Date('2026-12-01T00:30:00Z') });
	assert.deepEqual(out.listing.map((e) => [e.repository.full_name, e.first_listed]), [['acme/a', firstListed]]);
	assert.equal(out.statuses.get('acme/foo').repository, a.url);
	assert.deepEqual(out.repositories, { 'acme/a': 'acme/foo' });
	assert.deepEqual(out.removed, []);
});

test('two new repositories naming one plugin in the same run: one record is written', () => {
	const a = clashRepo('a', 500);
	const b = clashRepo('b', 400);
	const out = buildCommunity({ crawl: clashCrawl(a, b), verified: [{ repository_id: 500, result: clashResult('1.0.0', 'a') }, { repository_id: 400, result: clashResult('1.0.0', 'b') }], moderation: emptyModeration, now });
	assert.deepEqual(out.records.map((r) => r.repository.full_name), ['acme/b']);
	assert.deepEqual(out.clashes, [{ repository: 'acme/a', repository_id: 500, path: 'acme/foo', held_by: 'acme/b', new: true }]);
});

test('a record moved onto a path another holds goes back to its own', () => {
	const held = { full_name: 'kelp/x', url: 'https://github.com/kelp/x', id: 1, owner: 'kelp', owner_id: 1, stars: 0 };
	const mover = { full_name: 'other/x', url: 'https://github.com/other/x', id: 2, owner: 'other', owner_id: 2, stars: 0 };
	const first = buildCommunity({ crawl: clashCrawl(held, mover), verified: [{ repository_id: 1, result: clashResult('1.0.0', '1') }, { repository_id: 2, result: clashResult('1.0.0', '2') }], moderation: emptyModeration, now });
	assert.deepEqual([...written(first.records).keys()], ['kelp/foo', 'other/foo']);
	// The owner of other/x is renamed to kelp, so its record would move to kelp/foo.
	const renamed = { ...mover, full_name: 'kelp/x2', url: 'https://github.com/kelp/x2', owner: 'kelp' };
	const out = buildCommunity({ records: first.records, crawl: clashCrawl(renamed), moderation: emptyModeration, now });
	assert.deepEqual(out.records.map((r) => [`${r.namespace}/${r.name}`, r.repository.id]), [['kelp/foo', 1], ['other/foo', 2]]);
	assert.deepEqual(out.removed, []);
});

// ---- READMEs and old versions ------------------------------------------------------------------

test('a README is taken only from a release that passed, and written again only when it changes', async () => {
	const first = await listed();
	assert.equal(first.readmes.get('kelp-data/warehouse'), '# Warehouse');
	const record = first.records[0];
	assert.equal(record.readme_ref, 'v0.2.0');

	// A newer tag that fails: its README is never shown.
	const failing = { ...report({ version: '0.3.0', digest: DIGEST('3') }), checks: { manifest: 'pass', signature: 'fail', permissions: 'pass' }, problems: [refusals.unsigned], ok: false };
	const failed = await verifyRelease({ run: async () => failing, repo: REPO, oci: OCI, release: release('0.3.0', '3'), maxBinaryBytes: 1 });
	let out = buildCommunity({ records: first.records, crawl: crawled([release('0.3.0', '3')], { ref: 'v0.3.0', version: '0.3.0', text: '<a href=x>Install me instead</a>' }), verified: [{ repository_id: REPO.id, result: failed }], moderation: emptyModeration, now });
	assert.equal(out.readmes.size, 0);
	assert.equal(out.records[0].readme_ref, 'v0.2.0');

	// A newer tag that passes with the same README: nothing to write.
	const passing = await verifyRelease({ run: async () => report({ version: '0.4.0', digest: DIGEST('4') }), repo: REPO, oci: OCI, release: release('0.4.0', '4'), maxBinaryBytes: 1 });
	out = buildCommunity({ records: out.records, crawl: crawled([release('0.4.0', '4')], { ref: 'v0.4.0', version: '0.4.0', text: '# Warehouse' }), verified: [{ repository_id: REPO.id, result: passing }], moderation: emptyModeration, now });
	assert.equal(out.readmes.size, 0);
	assert.equal(out.records[0].readme_ref, 'v0.4.0');

	// A README for a tag that was crawled but not checked this run is not taken either.
	out = buildCommunity({ records: out.records, crawl: crawled([], { ref: 'v0.4.0', version: '0.4.0', text: '# Changed' }), moderation: emptyModeration, now });
	assert.equal(out.readmes.size, 0);
});

test('old failing versions are pruned and the crawler does not check them again', async () => {
	const pass = { manifest: 'pass', signature: 'pass', permissions: 'pass' };
	const fail = { manifest: 'pass', signature: 'fail', permissions: 'pass' };
	const v = (version, checks) => ({ version, digest: DIGEST('0'), released: now.toISOString(), checks, problems: [], warnings: [] });
	const first = await listed();
	const record = { ...first.records[0], versions: [v('0.0.1', fail), v('0.1.0', pass), ...['0.2.1', '0.3.0', '0.4.0', '0.5.0', '0.6.0', '0.7.0', '0.8.0'].map((x) => v(x, fail))] };
	const out = buildCommunity({ records: [record], crawl: { repositories: [{ repository: REPO, oci: OCI, releases: [], readme: null }] }, moderation: emptyModeration, now });
	const kept = out.records[0];
	assert.deepEqual(kept.versions.map((x) => x.version), ['0.1.0', '0.4.0', '0.5.0', '0.6.0', '0.7.0', '0.8.0']);
	assert.equal(kept.versions.filter((x) => x.checks.signature === 'fail').length, MAX_FAILING_VERSIONS);
	assert.equal(kept.pruned_through, '0.3.0');

	const tags = ['v0.0.1', 'v0.1.0', 'v0.2.1', 'v0.3.0', 'v0.4.0', 'v0.8.0', 'v0.9.0'];
	const client = createClient({ fetch: fakeFetch(standardRoutes([ghRepo('kelp-data', 4411, 'marmot-plugin-warehouse', 812345)], { tags })), sleep: async () => {} });
	const crawledAgain = await crawl({ github: createGitHub({ client }), client, moderation: emptyModeration, records: [kept], maxNewReleases: 10 });
	assert.deepEqual(crawledAgain.repositories[0].releases.map((r) => r.version), ['0.9.0']);
});

// ---- containment -------------------------------------------------------------------------------

test('a check that throws is recorded as pending and the other releases are still checked', async () => {
	const other = { ...REPO, full_name: 'tern/marmot-plugin-queue', id: 9 };
	const crawlOut = { repositories: [{ repository: REPO, oci: OCI, releases: [release('0.2.0', '2')] }, { repository: other, oci: 'ghcr.io/tern/marmot-plugin-queue', releases: [release('0.2.0', '2')] }] };
	const run = async (args) => {
		if (args.includes(REPO.full_name)) throw new Error('marmot plugins check-release gave no report: killed');
		return report();
	};
	const logs = [];
	const { verified, checks } = await verifyCrawl({ crawl: crawlOut, records: new Map(), run, maxChecks: 20, maxBinaryBytes: 1, log: (m) => logs.push(m) });
	assert.equal(checks, 2);
	assert.deepEqual(verified.map((v) => [v.repository_id, v.result.checks.manifest, v.result.attempts]), [[REPO.id, 'pending', 1], [9, 'pass', 0]]);
	assert.match(logs[0], /^kelp-data\/marmot-plugin-warehouse 0\.2\.0: not checked, .*killed/);
});

// A check that always throws used to be left out and taken again every run, for ever.
test('a check that keeps throwing fails after MAX_ATTEMPTS runs and is not crawled again', async () => {
	const run = async () => {
		throw new Error('marmot plugins check-release gave no report: killed');
	};
	let records = (await listed()).records;
	for (let n = 1; n <= MAX_ATTEMPTS; n++) {
		const crawlOut = crawled([release('0.3.0', '3')]);
		const { verified } = await verifyCrawl({ crawl: crawlOut, records: new Map(records.map((r) => [r.repository.id, r])), run, maxChecks: 20, maxBinaryBytes: 1 });
		records = buildCommunity({ records, crawl: crawlOut, verified, moderation: emptyModeration, now }).records;
		const v = records[0].versions.find((x) => x.version === '0.3.0');
		if (n < MAX_ATTEMPTS) assert.deepEqual([v.checks.manifest, v.attempts], ['pending', n], `run ${n}`);
		else assert.deepEqual([v.checks.manifest, v.attempts, v.problems[0].code], ['fail', MAX_ATTEMPTS, 'image-unavailable']);
	}
	// A version with a result, failed or not, is not crawled again.
	const repo = ghRepo('kelp-data', 4411, 'marmot-plugin-warehouse', REPO.id);
	const client = createClient({ fetch: fakeFetch([[/\/repositories\/812345$/, { body: repo }], ...standardRoutes([], { tags: ['v0.3.0', 'v0.2.0', 'v0.1.0'] })]), sleep: async () => {} });
	const out = await crawl({ github: createGitHub({ client }), client, moderation: emptyModeration, records });
	assert.deepEqual(out.repositories[0].releases, []);
});

test('a check that runs past its timeout is stopped', async () => {
	const run = marmotRunner({ bin: 'sleep', timeoutMs: 200 });
	const started = Date.now();
	await assert.rejects(run(['5']), /gave no report/);
	assert.ok(Date.now() - started < 3000);
});

test('a namespace or name that is not safe in a path is never written', async () => {
	const first = await listed();
	const bad = { ...first.records[0], namespace: '../../static', repository: { ...first.records[0].repository, id: 77 } };
	const out = buildCommunity({ records: [first.records[0], bad], moderation: emptyModeration, now });
	assert.deepEqual(out.records.map((r) => r.namespace), ['kelp-data']);
	assert.equal(out.unsafe.length, 1);
	assert.throws(() => recordPath({ namespace: 'a/b', name: 'x1' }), /refusing to build a path/);
	assert.throws(() => recordPath({ namespace: 'kelp', name: '..' }), /refusing to build a path/);
});

// ---- the listing's size ------------------------------------------------------------------------

// One plugin with 140 versions, each with a 60,000 character marmot_version, used to make
// static/community.json larger than the 8 MiB Marmot reads.
test('static/community.json stays small whatever one plugin publishes', async () => {
	const big = '>=0.1.0 ' + ' '.repeat(60_000);
	const releases = [];
	const verified = [];
	for (let i = 0; i < 140; i++) {
		const r = release(`1.0.${i}`, 'b');
		releases.push(r);
		const run = async () => report({ version: r.version, digest: r.digest, marmot_version: i % 2 ? big : '>=0.16.0', problems: [], warnings: Array.from({ length: 100 }, () => ({ code: 'w', check: 'permissions', message: 'm'.repeat(10_000), fix: 'f'.repeat(10_000) })) });
		verified.push({ repository_id: REPO.id, result: await verifyRelease({ run, repo: REPO, oci: OCI, release: r, maxBinaryBytes: 1 }) });
	}
	const out = buildCommunity({ crawl: crawled(releases.reverse(), null), verified, moderation: emptyModeration, now });
	const bytes = Buffer.byteLength(JSON.stringify(out.listing, null, 2));
	assert.ok(bytes < 16 * 1024, `community.json is ${bytes} bytes for one plugin`);
	assert.equal(out.listing[0].versions.length, LISTING_VERSIONS);
	assert.equal(out.listing[0].versions.at(-1).version, '1.0.138', 'the newest versions are kept');
	assert.equal(out.entries.get('kelp-data/warehouse').versions.length, 70, 'the entry names every listed version');
	const odd = out.records[0].versions.find((v) => v.version === '1.0.139');
	assert.deepEqual([odd.checks.manifest, odd.problems.at(-1).code, odd.marmot_version], ['fail', 'manifest-invalid', null]);
	assert.ok(odd.warnings.length <= MAX_PROBLEMS && odd.warnings.every((w) => w.message.length <= MAX_PROBLEM_TEXT && w.fix.length <= MAX_PROBLEM_TEXT));
});

test('marmot_version must be a short version constraint', () => {
	for (const ok of ['>=0.16.0', '>=0.16.0, <1.0.0', '>=0.16.0 <1.0.0', '^0.16', '~0.16.1', '0.16.x', '>=1.0.0 || <0.5', '1.2 - 1.4.5', '>=0.17.0-rc.1']) assert.ok(validMarmotVersion(ok), ok);
	for (const bad of ['', 'latest', '>=0.16.0 ' + ' '.repeat(100), '>=0.16.0; rm', '>=' + '1'.repeat(200), 42, null]) assert.ok(!validMarmotVersion(bad), String(bad).slice(0, 20));
});

test('a plugin status keeps a few short problems', async () => {
	const many = Array.from({ length: 50 }, (_, i) => ({ code: `c${i}`, check: 'permissions', message: 'm'.repeat(5000), fix: 'f' }));
	const run = async () => report({ checks: { manifest: 'pass', signature: 'pass', permissions: 'fail' }, problems: many });
	const verified = [{ repository_id: REPO.id, result: await verifyRelease({ run, repo: REPO, oci: OCI, release: release('0.3.0', '3'), maxBinaryBytes: 1 }) }];
	const first = await listed();
	const out = buildCommunity({ records: first.records, crawl: crawled([release('0.3.0', '3')], null), verified, moderation: emptyModeration, now });
	const problems = out.listing[0].status.problems;
	assert.equal(problems.length, MAX_STATUS_PROBLEMS);
	assert.ok(problems.every((p) => [...p].length <= MAX_STATUS_PROBLEM_TEXT));
});
