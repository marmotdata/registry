// Turns the committed community records, a crawl, its check results, community/moderation.yaml
// and install counts (community/installs.json) into the next records and what the site and Marmot
// read: the listing (a summary of each listed plugin), one entry per plugin and one status per plugin.

import { createHash } from 'node:crypto';
import { blockedPublisher } from './moderation.mjs';
import { compareVersions } from './crawl.mjs';
import { capText, MAX_DESCRIPTION } from './verify.mjs';

const NAME_RE = /^[a-z0-9][a-z0-9-]{1,38}$/;
const NEW_PUBLISHER_DAYS = 30;
/** Failing versions kept per record, newest first, besides those newer than its newest passed version being kept anyway up to this. */
export const MAX_FAILING_VERSIONS = 5;
const RECENT_DAYS = 90;
/** The versions of each plugin static/community.json names, newest first; its own entry names them all. */
export const LISTING_VERSIONS = 10;
/** The most status problems kept for a plugin, and the longest, in characters. */
export const MAX_STATUS_PROBLEMS = 5;
export const MAX_STATUS_PROBLEM_TEXT = 300;
export const INSTALL_BUCKETS = { '10+': 10, '50+': 50, '100+': 100, '500+': 500, '1k+': 1000 };
const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';

const passed = (v) => v.checks && ['manifest', 'signature', 'permissions'].every((c) => v.checks[c] === 'pass');
const isPending = (v) => v.checks?.manifest === 'pending';
const line = (p) => `${p.code}: ${p.message} ${p.fix}`;

const NAMESPACE_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;

/** Whether a record's namespace and name are safe to build a file path from: a GitHub login in lower case and a plugin name. */
export const hasSafePath = (r) => typeof r?.namespace === 'string' && typeof r?.name === 'string' && NAMESPACE_RE.test(r.namespace) && NAME_RE.test(r.name);

/** The path a plugin's files live at, community/<namespace>/<name>. Throws for a namespace or name that is not safe in a path. */
export function recordPath(r) {
	if (!hasSafePath(r)) throw new Error(`refusing to build a path from ${JSON.stringify(r?.namespace)?.slice(0, 50)}/${JSON.stringify(r?.name)?.slice(0, 50)}`);
	return `${r.namespace}/${r.name}`;
}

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
	const unsafe = records.filter((r) => !hasSafePath(r)).map((r) => r.repository?.full_name ?? null);
	records = records.filter(hasSafePath);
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
				description: named.description || capText(repo.description, MAX_DESCRIPTION) || '',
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
		if (!hasSafePath(record)) {
			// An owner login that cannot be a path segment; the record is left as it was committed.
			unsafe.push(repo.full_name);
			const original = records.find((r) => r.repository.id === repo.id);
			if (original) byRepo.set(repo.id, structuredClone(original));
			else byRepo.delete(repo.id);
			continue;
		}
		for (const result of results) mergeRelease(record, result, nowISO);
		// The README shown is the one at a release that passed in this run, never at an unchecked tag;
		// it is written again only when its text changes.
		const readme = crawled.readme;
		const at = readme && record.versions.find((v) => v.version === readme.version);
		if (at && passed(at) && results.some((r) => r.version === readme.version)) {
			const sha256 = createHash('sha256').update(readme.text).digest('hex');
			record.readme_ref = readme.ref;
			if (record.readme_sha256 !== sha256) {
				record.readme_sha256 = sha256;
				readmes.set(repo.id, readme.text);
			}
		}
		pruneVersions(record);
	}

	let outRecords = [];
	const removed = [];
	for (const [id, record] of byRepo) {
		if (blockedPublisher(moderation, record.repository.owner_id)) {
			if (originalPaths.has(id)) removed.push(originalPaths.get(id));
			continue;
		}
		outRecords.push(record);
	}
	const originals = new Map(records.map((r) => [r.repository.id, r]));
	const clashes = resolveNameClashes(outRecords, originals, originalPaths);
	for (const c of clashes) readmes.delete(c.repository_id);
	for (const record of outRecords) {
		const id = record.repository.id;
		if (originalPaths.has(id) && originalPaths.get(id) !== recordPath(record)) removed.push(originalPaths.get(id));
	}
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
		if (r.status.state === 'listed') listing.push(summaryOf(entry));
	}
	listing.sort((a, b) => b.rank - a.rank || `${a.namespace}/${a.name}`.localeCompare(`${b.namespace}/${b.name}`));
	const readmesByPath = new Map([...readmes].filter(([id]) => outRecords.some((r) => r.repository.id === id)).map(([id, text]) => [recordPath(byRepo.get(id)), text]));
	const repositories = Object.fromEntries(outRecords.filter((r) => r.repository.full_name).map((r) => [r.repository.full_name.toLowerCase(), recordPath(r)]));
	const clashed = clashes.map(({ repository, repository_id, path, held_by, new: isNew }) => ({ repository, repository_id, path, held_by, new: isNew }));
	return { records: outRecords, listing, entries, statuses, repositories, readmes: readmesByPath, removed: [...new Set(removed)].filter((p) => !outRecords.some((r) => recordPath(r) === p)), clashes: clashed, unsafe };
}

/**
 * Drops the failing versions no one needs: those older than the newest version that passed, and
 * all but the newest MAX_FAILING_VERSIONS of the rest. pruned_through remembers the highest version
 * dropped, so the crawler never checks those tags again.
 */
export function pruneVersions(record) {
	const newestPassed = record.versions.filter(passed).at(-1)?.version;
	const failing = record.versions.filter((v) => !passed(v) && !isPending(v));
	const keep = new Set(failing.filter((v) => !newestPassed || compareVersions(v.version, newestPassed) > 0).slice(-MAX_FAILING_VERSIONS));
	const dropped = failing.filter((v) => !keep.has(v));
	if (!dropped.length) return;
	record.versions = record.versions.filter((v) => !dropped.includes(v));
	const highest = [record.pruned_through, ...dropped.map((v) => v.version)].filter(Boolean).sort(compareVersions).at(-1);
	record.pruned_through = highest;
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

/**
 * Two repositories may never be written to one path, community/<namespace>/<name>. The record
 * already there keeps it, with its first_listed; among records new to the path, the one listed
 * first, then the lowest repository ID, takes it. A record that loses goes back to what was
 * committed for it, at its own path, or, if it is new, is left out. Changes records in place and
 * returns what was turned away.
 */
function resolveNameClashes(records, originals, originalPaths) {
	const clashes = [];
	for (let changed = true; changed; ) {
		changed = false;
		const byPath = new Map();
		for (const r of records) {
			const list = byPath.get(recordPath(r)) ?? [];
			list.push(r);
			byPath.set(recordPath(r), list);
		}
		for (const [path, list] of byPath) {
			if (list.length < 2) continue;
			const holds = (r) => (originalPaths.get(r.repository.id) === path ? 0 : 1);
			list.sort((a, b) => holds(a) - holds(b) || (a.first_listed ?? '9999').localeCompare(b.first_listed ?? '9999') || a.repository.id - b.repository.id);
			for (const loser of list.slice(1)) {
				const id = loser.repository.id;
				const original = originals.get(id);
				const i = records.indexOf(loser);
				if (original && originalPaths.get(id) !== path) {
					records[i] = structuredClone(original);
					changed = true;
				} else {
					records.splice(i, 1);
				}
				clashes.push({ repository: loser.repository.full_name, repository_id: id, path, held_by: list[0].repository.full_name, new: !original });
			}
		}
	}
	return clashes;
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
	if (applies && mod.delisted) state = 'delisted';
	else if (listable.length) state = 'listed';
	else if (record.versions.length && record.versions.every(isPending)) state = 'pending';
	else state = 'failing';
	const problems = [];
	if (newest && !passed(newest) && !isPending(newest)) problems.push(...newest.problems.map(line));
	for (const v of listable) problems.push(...(v.problems ?? []).filter((p) => p.code === 'version-moved').map(line));
	if (state === 'listed' && !record.first_listed) record.first_listed = nowISO;
	record.status = {
		state,
		problems: problems.slice(0, MAX_STATUS_PROBLEMS).map((p) => capText(p, MAX_STATUS_PROBLEM_TEXT)),
		warnings: listable.at(-1)?.warnings ?? [],
		new_publisher: record.status?.new_publisher ?? false,
		...(state === 'delisted' ? { reason: mod.reason } : {})
	};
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

/**
 * A plugin as static/community.json lists it: what Marmot reads from the listing and what a card
 * shows. Permissions, checks, warnings, the publisher and all but the newest LISTING_VERSIONS
 * versions are only in the plugin's own entry.
 */
export function summaryOf(entry) {
	return {
		namespace: entry.namespace,
		name: entry.name,
		display_name: entry.display_name,
		description: entry.description,
		category: entry.category,
		icon: entry.icon,
		tier: entry.tier,
		repository: entry.repository,
		oci: entry.oci,
		identity: entry.identity,
		versions: entry.versions.slice(-LISTING_VERSIONS).map(({ version, digest, released, marmot_version }) => ({ version, digest, released, marmot_version })),
		latest_version: entry.latest_version,
		rank: entry.rank,
		installs: entry.installs,
		first_listed: entry.first_listed,
		status: { state: entry.status.state, problems: entry.status.problems, new_publisher: entry.status.new_publisher }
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
			released: v.released ?? null,
			platforms: v.platforms ?? [],
			state: v.yanked ? 'yanked' : isPending(v) ? 'pending' : passed(v) ? 'listed' : 'failing',
			checks: v.checks,
			problems: v.problems ?? [],
			warnings: v.warnings ?? [],
			...(v.yanked_reason ? { reason: v.yanked_reason } : {})
		}))
	};
}
