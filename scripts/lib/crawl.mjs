// Finds community plugin releases: repositories with the marmot-plugin topic or listed in
// community/known.yaml, their version tags, the marmot-plugin.yaml at each new tag and the digest
// the tag's image has. Nothing is trusted here; verify-community.mjs checks every release.
//
// A run works in two passes so no number of new repositories can keep a listed plugin from being
// checked: first every listed plugin, read by its repository ID, and every known.yaml entry; then
// what the topic search finds, at most perOwner repositories per owner and maxNewOwners owners with
// nothing listed yet, whose GitHub accounts must be minOwnerAgeDays old. Within each pass the
// repositories checked longest ago go first, by the crawl state (community/crawl-state.json), which
// remembers every repository visited, listed or not. One repository may make perRepoRequests
// requests; whatever goes wrong with it is recorded as skipped and the crawl moves on. A
// repository found by search whose new tags have no image to pull waits longer each time.

import { BudgetExhausted, RateLimited } from './http.mjs';
import { resolveDigest } from './oci.mjs';
import { blockedPublisher } from './moderation.mjs';

export const TOPIC = 'marmot-plugin';
const TAG_RE = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const FULL_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const OCI_RE = /^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9._/-]+$/;

/** The image repository a GitHub repository's releases are pushed to by the release action. */
export function defaultOCI(fullName) {
	return `ghcr.io/${fullName.toLowerCase()}`;
}

/** Orders versions newest first, by semver precedence with pre-releases before their release. */
export function compareVersions(a, b) {
	const pa = a.split(/[.-]/);
	const pb = b.split(/[.-]/);
	for (let i = 0; i < 3; i++) {
		const d = Number(pa[i]) - Number(pb[i]);
		if (d) return d;
	}
	const preA = a.includes('-');
	const preB = b.includes('-');
	if (preA !== preB) return preA ? -1 : 1;
	return a.localeCompare(b);
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** The longest a repository whose new tags have no image waits between checks. */
export const MAX_BACKOFF_MS = 7 * DAY;

/** When a repository whose new tags had no image misses times in a row is next checked: 1, 2, 4 ... hours, at most a week. */
export function backoffUntil(now, misses) {
	return new Date(now.getTime() + Math.min(HOUR * 2 ** Math.max(misses - 1, 0), MAX_BACKOFF_MS)).toISOString();
}

const isStop = (err) => err instanceof BudgetExhausted || err instanceof RateLimited;

/**
 * Crawls once. records are the committed community records, used to skip versions already checked
 * and to find the listed plugins; state is the crawl state the last run returned. Returns
 * { repositories, skipped, incomplete, state }, state being what the next run is given.
 */
export async function crawl({
	github,
	client,
	known = [],
	moderation,
	records = [],
	state = {},
	now = new Date(),
	maxRepos = 200,
	perOwner = 10,
	maxNewOwners = 5,
	minOwnerAgeDays = 30,
	perRepoRequests = 16,
	maxNewReleases = 3,
	log = () => {}
}) {
	const out = { repositories: [], skipped: [], incomplete: null, state: null };
	const nowISO = now.toISOString();
	const byId = new Map(records.map((r) => [r.repository?.id, r]));
	const repoState = new Map(Object.entries(state.repositories ?? {}).map(([id, s]) => [Number(id), { ...s }]));
	const owners = new Map(Object.entries(state.owners ?? {}).map(([id, o]) => [Number(id), { ...o }]));
	const lastChecked = (id) => repoState.get(id)?.last_checked ?? byId.get(id)?.last_checked ?? '';
	const visited = new Set();
	const seenInSearch = new Set();

	const skip = (repository, reason) => out.skipped.push({ repository, reason });
	const touch = (id, fullName, ownerId) => {
		if (!Number.isSafeInteger(id)) return;
		const s = repoState.get(id) ?? {};
		repoState.set(id, { ...s, full_name: fullName ?? s.full_name, owner_id: ownerId ?? s.owner_id, last_checked: nowISO });
	};
	const refusal = (r) => (r.private ? 'private' : r.archived ? 'archived' : r.disabled ? 'disabled' : blockedPublisher(moderation, r.owner?.id) ? 'publisher blocked' : null);

	/** Reads one repository's new tags; throws only what stops the whole run. */
	async function visit(repo, { oci, backoff }) {
		visited.add(repo.id);
		const name = repo.full_name;
		try {
			const record = byId.get(repo.id);
			const seen = new Set((record?.versions ?? []).filter((v) => v.digest && v.checks?.manifest !== 'pending').map((v) => v.version));
			const tags = (await github.tags(name))
				.map((t) => ({ tag: t.name, version: TAG_RE.exec(t.name)?.[1] }))
				.filter((t) => t.version)
				.sort((a, b) => compareVersions(b.version, a.version));
			// Versions at or below pruned_through failed and were dropped from the record; they are not checked again.
			const floor = record?.pruned_through;
			const fresh = tags.filter((t) => !seen.has(t.version) && !(floor && compareVersions(t.version, floor) <= 0)).slice(0, maxNewReleases);
			const releases = [];
			for (const t of fresh) {
				const manifest = await github.manifest(name, t.tag);
				const digest = manifest === null ? null : await resolveDigest(client, oci, t.tag);
				releases.push({ version: t.version, tag: t.tag, manifest, digest });
			}
			const newest = fresh[0];
			let readme = null;
			if (newest) {
				try {
					const text = await github.readme(name, newest.tag);
					if (text !== null) readme = { ref: newest.tag, version: newest.version, text };
				} catch (err) {
					if (isStop(err)) throw err;
					// A README that cannot be read is left out; the releases are still checked.
				}
			}
			const s = repoState.get(repo.id) ?? {};
			if (backoff && releases.length && releases.every((r) => !r.digest)) {
				const misses = (s.misses ?? 0) + 1;
				repoState.set(repo.id, { ...s, misses, next_check: backoffUntil(now, misses) });
			} else if (releases.some((r) => r.digest)) {
				const { misses, next_check, ...rest } = s;
				repoState.set(repo.id, rest);
			}
			out.repositories.push({
				repository: {
					full_name: name,
					url: repo.html_url,
					id: repo.id,
					owner: repo.owner.login,
					owner_id: repo.owner.id,
					stars: repo.stargazers_count ?? 0,
					description: repo.description ?? ''
				},
				oci,
				releases,
				readme
			});
			log(`${name}: ${releases.length} new release${releases.length === 1 ? '' : 's'}`);
		} catch (err) {
			if (isStop(err)) throw err;
			skip(name, `could not be read: ${String(err.message).slice(0, 200)}`);
			log(`${name}: skipped, ${err.message}`);
		} finally {
			touch(repo.id, name, repo.owner?.id);
		}
	}

	/** Whether a new owner's GitHub account is old enough, from the state when it was looked up before. */
	async function ownerOldEnough(owner) {
		let created = owners.get(owner.id)?.created_at;
		if (!created) {
			const account = await github.account(owner.login);
			if (!account || account.id !== owner.id || !account.created_at) return false;
			created = account.created_at;
			owners.set(owner.id, { created_at: created });
		}
		return now.getTime() - Date.parse(created) >= minOwnerAgeDays * DAY;
	}

	try {
		// Pass one: listed plugins by repository ID, then known.yaml, each checked longest ago first.
		const knownOCI = new Map();
		const first = [];
		for (const r of records) {
			const id = r.repository?.id;
			if (r.status?.state === 'listed' && Number.isSafeInteger(id)) first.push({ id, label: r.repository.full_name ?? String(id) });
		}
		const idByName = new Map([...repoState].map(([id, s]) => [String(s.full_name ?? '').toLowerCase(), id]));
		for (const k of known) {
			if (!FULL_NAME_RE.test(k.repository ?? '')) {
				skip(k.repository, 'known.yaml entry is not <owner>/<repo>');
				continue;
			}
			if (k.oci !== undefined && !OCI_RE.test(k.oci)) {
				skip(k.repository, 'known.yaml oci is not an image repository');
				continue;
			}
			if (k.oci) knownOCI.set(k.repository.toLowerCase(), k.oci);
			first.push({ fullName: k.repository, id: idByName.get(k.repository.toLowerCase()), label: k.repository });
		}
		first.sort((a, b) => lastChecked(a.id).localeCompare(lastChecked(b.id)));
		for (const item of first) {
			if (item.id !== undefined && visited.has(item.id)) continue;
			client.limit(perRepoRequests);
			let repo;
			try {
				repo = item.fullName ? await github.repository(item.fullName) : await github.repositoryById(item.id);
			} catch (err) {
				if (isStop(err)) throw err;
				skip(item.label, `could not be read: ${String(err.message).slice(0, 200)}`);
				touch(item.id);
				continue;
			}
			if (!repo) {
				skip(item.label, 'not found');
				touch(item.id);
				continue;
			}
			if (visited.has(repo.id)) continue;
			const reason = refusal(repo);
			if (reason) {
				skip(repo.full_name, reason);
				touch(repo.id, repo.full_name, repo.owner?.id);
				continue;
			}
			await visit(repo, { oci: knownOCI.get(repo.full_name.toLowerCase()) ?? defaultOCI(repo.full_name), backoff: false });
		}
		client.limit(Infinity);

		// Pass two: what the topic search finds that pass one did not visit.
		const found = await github.searchTopic(TOPIC, maxRepos);
		for (const r of found) seenInSearch.add(r.id);
		const established = new Set(records.filter((r) => r.status?.state === 'listed').map((r) => r.repository?.owner_id));
		const candidates = found
			.filter((r) => !visited.has(r.id))
			.filter((r) => {
				const reason = refusal(r);
				if (reason) skip(r.full_name, reason);
				return !reason;
			})
			.filter((r) => {
				const next = repoState.get(r.id)?.next_check;
				const waiting = next && next > nowISO;
				if (waiting) skip(r.full_name, `its new tags had no image; next checked after ${next}`);
				return !waiting;
			})
			// Never checked first, then checked longest ago; the oldest repository first among equals.
			.sort((a, b) => lastChecked(a.id).localeCompare(lastChecked(b.id)) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.id - b.id);

		const perOwnerCount = new Map();
		const newOwners = new Set();
		for (const repo of candidates) {
			const ownerId = repo.owner?.id;
			const n = (perOwnerCount.get(ownerId) ?? 0) + 1;
			if (n > perOwner) {
				skip(repo.full_name, `more than ${perOwner} repositories from one owner in a run`);
				continue;
			}
			if (!established.has(ownerId) && !newOwners.has(ownerId)) {
				if (newOwners.size >= maxNewOwners) {
					skip(repo.full_name, `more than ${maxNewOwners} new publishers in a run`);
					continue;
				}
				client.limit(perRepoRequests);
				let oldEnough;
				try {
					oldEnough = await ownerOldEnough(repo.owner);
				} catch (err) {
					if (isStop(err)) throw err;
					skip(repo.full_name, `could not read its owner: ${String(err.message).slice(0, 200)}`);
					continue;
				}
				if (!oldEnough) {
					skip(repo.full_name, `its owner's GitHub account is less than ${minOwnerAgeDays} days old`);
					touch(repo.id, repo.full_name, ownerId);
					continue;
				}
				newOwners.add(ownerId);
			}
			perOwnerCount.set(ownerId, n);
			client.limit(perRepoRequests);
			await visit(repo, { oci: defaultOCI(repo.full_name), backoff: true });
		}
	} catch (err) {
		if (!isStop(err)) throw err;
		out.incomplete = err.message;
		log(err.message);
	} finally {
		client.limit(Infinity);
	}

	// The state keeps what can be visited again: records, known.yaml entries and what the search found.
	const keep = new Set([...byId.keys(), ...visited, ...seenInSearch]);
	const repositories = {};
	for (const [id, s] of [...repoState].sort((a, b) => a[0] - b[0])) if (keep.has(id) || known.some((k) => k.repository?.toLowerCase() === String(s.full_name ?? '').toLowerCase())) repositories[id] = s;
	const ownerIds = new Set(Object.values(repositories).map((s) => s.owner_id));
	const ownersOut = {};
	for (const [id, o] of [...owners].sort((a, b) => a[0] - b[0])) if (ownerIds.has(id)) ownersOut[id] = o;
	out.state = { repositories, owners: ownersOut };
	return out;
}
