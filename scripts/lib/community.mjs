// Turns the committed community records, a crawl, its check results, community/moderation.yaml
// and install counts (community/installs.json) into the next records and what the site and Marmot
// read: the listing, one entry per plugin and one status per plugin.

import { blockedPublisher } from './moderation.mjs';
import { compareVersions } from './crawl.mjs';

const NAME_RE = /^[a-z0-9][a-z0-9-]{1,38}$/;
const NEW_PUBLISHER_DAYS = 30;
const RECENT_DAYS = 90;
export const INSTALL_BUCKETS = { '10+': 10, '50+': 50, '100+': 100, '500+': 500, '1k+': 1000 };
const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';

const passed = (v) => v.checks && ['manifest', 'signature', 'permissions'].every((c) => v.checks[c] === 'pass');
const isPending = (v) => v.checks?.manifest === 'pending';
const line = (p) => `${p.code}: ${p.message} ${p.fix}`;

/** The path a plugin's files live at, community/<namespace>/<name>. */
export const recordPath = (r) => `${r.namespace}/${r.name}`;

function problem(code, check, message, fix) {
	return { code, check, message, fix };
}

/**
 * Merges and returns { records, listing, entries, statuses, repositories, readmes, removed }.
 * repositories maps each record's repository, owner/repo in lower case, to its plugin, so a status
 * can be looked up by the repository an author knows. records are the
 * committed records (parsed JSON), crawl the output of crawl-community.mjs, verified the output of
 * verify-community.mjs; both may be absent, as on a site build.
 */
export function buildCommunity({ records = [], crawl = null, verified = [], moderation, installs = {}, now = new Date() }) {
	const byRepo = new Map(records.map((r) => [r.repository.id, structuredClone(r)]));
	const originalPaths = new Map(records.map((r) => [r.repository.id, recordPath(r)]));
	const readmes = new Map();
	const nowISO = now.toISOString();

	for (const crawled of crawl?.repositories ?? []) {
		const repo = crawled.repository;
		let record = byRepo.get(repo.id);
		const results = verified.filter((v) => v.repository_id === repo.id).map((v) => v.result);
		if (!record) {
			// A repository becomes a record with its first checked release, named by that release's manifest.
			const named = results.find((r) => r.name && NAME_RE.test(r.name));
			if (!named) continue;
			record = {
				namespace: repo.owner.toLowerCase(),
				name: named.name,
				display_name: named.display_name || named.name,
				description: named.description || repo.description || '',
				category: null,
				icon: null,
				tier: 'community',
				repository: {},
				publisher: {},
				oci: crawled.oci,
				identity: { issuer: GITHUB_ISSUER, signer_workflow: null, source_repository: repo.full_name },
				first_listed: null,
				last_checked: null,
				readme_ref: null,
				versions: [],
				status: { state: 'pending', problems: [], warnings: [], new_publisher: false }
			};
			byRepo.set(repo.id, record);
		}
		record.namespace = repo.owner.toLowerCase();
		record.repository = { url: repo.url, full_name: repo.full_name, id: repo.id, owner_id: repo.owner_id, stars: repo.stars };
		record.publisher = { login: repo.owner, url: `https://github.com/${repo.owner}` };
		record.identity.source_repository = repo.full_name;
		record.last_checked = nowISO;
		if (crawled.readme) {
			readmes.set(repo.id, crawled.readme.text);
			record.readme_ref = crawled.readme.ref;
		}
		for (const result of results) mergeRelease(record, result, nowISO);
	}

	const outRecords = [];
	const removed = [];
	for (const [id, record] of byRepo) {
		if (blockedPublisher(moderation, record.repository.owner_id)) {
			if (originalPaths.has(id)) removed.push(originalPaths.get(id));
			continue;
		}
		if (originalPaths.has(id) && originalPaths.get(id) !== recordPath(record)) removed.push(originalPaths.get(id));
		outRecords.push(record);
	}
	resolveNameClashes(outRecords);
	for (const record of outRecords) applyStatus(record, moderation, nowISO);

	const firstListedByOwner = new Map();
	for (const r of outRecords) {
		if (!r.first_listed) continue;
		const prev = firstListedByOwner.get(r.repository.owner_id);
		if (!prev || r.first_listed < prev) firstListedByOwner.set(r.repository.owner_id, r.first_listed);
	}
	for (const r of outRecords) {
		const first = firstListedByOwner.get(r.repository.owner_id);
		r.status.new_publisher = !first || now.getTime() - Date.parse(first) < NEW_PUBLISHER_DAYS * 86400_000;
	}

	outRecords.sort((a, b) => recordPath(a).localeCompare(recordPath(b)));
	const entries = new Map();
	const statuses = new Map();
	const listing = [];
	for (const r of outRecords) {
		const id = recordPath(r);
		statuses.set(id, statusOf(r, nowISO));
		if (r.status.state !== 'listed' && r.status.state !== 'delisted') continue;
		const entry = entryOf(r, installs, now);
		entries.set(id, entry);
		if (r.status.state === 'listed') listing.push(entry);
	}
	listing.sort((a, b) => b.rank - a.rank || `${a.namespace}/${a.name}`.localeCompare(`${b.namespace}/${b.name}`));
	const readmesByPath = new Map([...readmes].filter(([id]) => outRecords.some((r) => r.repository.id === id)).map(([id, text]) => [recordPath(byRepo.get(id)), text]));
	const repositories = Object.fromEntries(outRecords.filter((r) => r.repository.full_name).map((r) => [r.repository.full_name.toLowerCase(), recordPath(r)]));
	return { records: outRecords, listing, entries, statuses, repositories, readmes: readmesByPath, removed: [...new Set(removed)] };
}

/** Adds one checked release to a record. A version that was listed keeps its digest: a moved tag is a problem, never a new listing. */
function mergeRelease(record, result, nowISO) {
	const existing = record.versions.find((v) => v.version === result.version);
	if (existing && passed(existing) && existing.digest !== result.digest) {
		existing.problems = [
			...(existing.problems ?? []).filter((p) => p.code !== 'version-moved'),
			problem('version-moved', 'manifest', `The tag v${result.version} now holds ${result.digest}, not the ${existing.digest} that was listed.`, 'Never move a release tag; release a new version instead.')
		];
		return;
	}
	const version = {
		version: result.version,
		digest: result.digest,
		released: existing?.released ?? nowISO,
		marmot_version: result.marmot_version ?? null,
		permissions: result.permissions ?? null,
		platforms: result.platforms ?? [],
		checks: result.checks,
		problems: [...result.problems],
		warnings: result.warnings ?? [],
		...(result.attempts ? { attempts: result.attempts } : {})
	};
	if (passed(version) && result.name && result.name !== record.name) {
		version.checks = { ...version.checks, manifest: 'fail' };
		version.problems.push(problem('manifest-name', 'manifest', `marmot-plugin.yaml names the plugin ${result.name}, but this repository publishes ${record.name}.`, `Keep name: ${record.name}; a new name is a new plugin in a repository of its own.`));
	}
	if (passed(version) && record.identity.signer_workflow && result.workflow && result.workflow !== record.identity.signer_workflow) {
		version.checks = { ...version.checks, signature: 'fail' };
		version.problems.push(problem('signature-identity', 'signature', `Signed by ${result.workflow}, but earlier releases were signed by ${record.identity.signer_workflow}.`, `Release from ${record.identity.signer_workflow}, or ask for the listing to be updated in the registry repository.`));
	}
	if (passed(version)) {
		record.identity.signer_workflow ??= result.workflow;
		record.display_name = result.display_name || record.display_name;
		record.category = result.category ?? record.category;
		record.icon = result.icon ?? record.icon;
		record.description = result.description || record.description;
	}
	record.versions = record.versions.filter((v) => v.version !== result.version);
	record.versions.push(version);
	record.versions.sort((a, b) => compareVersions(a.version, b.version));
}

/** Two repositories of one owner may not publish the same name: the one listed first keeps it. */
function resolveNameClashes(records) {
	const owners = new Map();
	for (const r of records) {
		const key = recordPath(r);
		const list = owners.get(key) ?? [];
		list.push(r);
		owners.set(key, list);
	}
	for (const list of owners.values()) {
		if (list.length < 2) continue;
		list.sort((a, b) => (a.first_listed ?? '9999').localeCompare(b.first_listed ?? '9999') || a.repository.id - b.repository.id);
		for (const r of list.slice(1)) {
			r.name_taken_by = list[0].repository.full_name;
		}
	}
}

function applyStatus(record, moderation, nowISO) {
	const id = recordPath(record);
	const mod = moderation.plugins[id];
	const applies = mod && (!mod.repository_id || mod.repository_id === record.repository.id);
	const yanked = new Map((applies ? mod.yanked ?? [] : []).map((y) => [y.version, y]));
	for (const v of record.versions) {
		const y = yanked.get(v.version);
		v.yanked = !!y && (!y.digest || y.digest === v.digest);
		if (v.yanked) v.yanked_reason = y.reason;
		else delete v.yanked_reason;
	}
	const listable = record.versions.filter((v) => passed(v) && !v.yanked);
	const newest = record.versions.at(-1);
	let state;
	if (record.name_taken_by) state = 'failing';
	else if (applies && mod.delisted) state = 'delisted';
	else if (listable.length) state = 'listed';
	else if (record.versions.length && record.versions.every(isPending)) state = 'pending';
	else state = 'failing';
	const problems = [];
	if (record.name_taken_by) problems.push(`name-taken: ${record.name_taken_by} already publishes ${id}. Give this plugin another name in marmot-plugin.yaml.`);
	if (newest && !passed(newest) && !isPending(newest)) problems.push(...newest.problems.map(line));
	for (const v of listable) problems.push(...(v.problems ?? []).filter((p) => p.code === 'version-moved').map(line));
	if (state === 'listed' && !record.first_listed) record.first_listed = nowISO;
	record.status = {
		state,
		problems,
		warnings: listable.at(-1)?.warnings ?? [],
		new_publisher: record.status?.new_publisher ?? false,
		...(state === 'delisted' ? { reason: mod.reason } : {})
	};
	delete record.name_taken_by;
}

function rankOf(record, installs, now) {
	const bucket = installs[recordPath(record)];
	const count = INSTALL_BUCKETS[typeof bucket === 'string' ? bucket : bucket?.bucket] ?? 0;
	const latest = record.versions.filter((v) => passed(v) && !v.yanked).at(-1);
	const recent = latest && now.getTime() - Date.parse(latest.released) < RECENT_DAYS * 86400_000 ? 0.5 : 0;
	return Math.round((2 * Math.log10(1 + count) + Math.log10(1 + (record.repository.stars ?? 0)) + recent) * 100) / 100;
}

/** What Marmot and the site read for one plugin: only the versions that passed every check and are not yanked. */
function entryOf(record, installs, now) {
	const versions = record.versions
		.filter((v) => passed(v) && !v.yanked)
		.map((v) => ({ version: v.version, digest: v.digest, released: v.released, marmot_version: v.marmot_version, permissions: v.permissions, checks: v.checks }));
	const bucket = installs[recordPath(record)];
	return {
		namespace: record.namespace,
		name: record.name,
		display_name: record.display_name,
		description: record.description,
		category: record.category,
		icon: record.icon,
		tier: record.tier,
		repository: record.repository,
		publisher: record.publisher,
		oci: record.oci,
		identity: record.identity,
		versions,
		latest_version: versions.at(-1)?.version ?? null,
		rank: rankOf(record, installs, now),
		installs: (typeof bucket === 'string' ? bucket : bucket?.bucket) ?? null,
		first_listed: record.first_listed,
		status: record.status
	};
}

function statusOf(record, nowISO) {
	return {
		id: recordPath(record),
		state: record.status.state,
		checked: record.last_checked ?? nowISO,
		repository: record.repository.url,
		new_publisher: record.status.new_publisher,
		reason: record.status.reason ?? null,
		problems: record.status.problems,
		releases: [...record.versions].reverse().map((v) => ({
			version: v.version,
			digest: v.digest,
			state: v.yanked ? 'yanked' : isPending(v) ? 'pending' : passed(v) ? 'listed' : 'failing',
			checks: v.checks,
			problems: v.problems ?? [],
			warnings: v.warnings ?? [],
			...(v.yanked_reason ? { reason: v.yanked_reason } : {})
		}))
	};
}
