// Finds community plugin releases: repositories with the marmot-plugin topic or listed in
// community/known.yaml, their version tags, the marmot-plugin.yaml at each new tag and the digest
// the tag's image has. Nothing is trusted here; verify-community.mjs checks every release.
//
// A run works in two passes so no number of new repositories can keep a listed plugin from being
// checked: first every listed plugin, read by its repository ID, and every known.yaml entry; then
// what the topic search finds, at most perOwner repositories per owner and maxNewOwners owners with
// nothing listed yet, whose GitHub accounts must be minOwnerAgeDays old. Pass one may spend only
// what leaves searchReserve of the budget, so no number of listed plugins keeps new ones out.
// Within each pass the repositories checked longest ago go first, by the crawl state
// (community/crawl-state.json), which remembers every repository visited, listed or not. One
// repository may make perRepoRequests requests; whatever goes wrong with it is recorded as skipped
// and the crawl moves on. A repository whose new tags have no image to pull waits longer each time,
// and one whose owner's account is too young waits until it is old enough.

import { BudgetExhausted, RateLimited, TimeUp } from './http.mjs';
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
/** The longest a plugin with a record waits, so that its next good release is never held back long. */
export const MAX_RECORD_BACKOFF_MS = 6 * HOUR;

/** When a repository whose new tags had no image misses times in a row is next checked: 1, 2, 4 ... hours, at most max. */
export function backoffUntil(now, misses, max = MAX_BACKOFF_MS) {
	return new Date(now.getTime() + Math.min(HOUR * 2 ** Math.max(misses - 1, 0), max)).toISOString();
}

/** The most results GitHub's search API returns for one query. */
export const SEARCH_MAX = 1000;

const isStop = (err) => err instanceof BudgetExhausted || err instanceof RateLimited || err instanceof TimeUp;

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
	perRepoRequests = 24,
	maxNewReleases = 3,
	searchReserve = 0.25,
	log = () => {}
}) {
	const out = { repositories: [], skipped: [], incomplete: null, state: null };
	const nowISO = now.toISOString();
	const byId = new Map(records.map((r) => [r.repository?.id, r]));
	const repoState = new Map(Object.entries(state.repositories ?? {}).map(([id, s]) => [Number(id), { ...s }]));
	const owners = new Map(Object.entries(state.owners ?? {}).map(([id, o]) => [Number(id), { ...o }]));
	const lastChecked = (id) => repoState.get(id)?.last_checked ?? byId.get(id)?.last_checked ?? '';
	const waitingUntil = (id) => {
		const next = repoState.get(id)?.next_check;
		return next && next > nowISO ? next : null;
	};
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
	async function visit(repo, { oci }) {
		visited.add(repo.id);
		const name = repo.full_name;
		const checkedBefore = lastChecked(repo.id);
		try {
			const record = byId.get(repo.id);
			// Every version with a result is done, failed or not; only pending ones are read again.
			const seen = new Set((record?.versions ?? []).filter((v) => v.checks?.manifest !== 'pending').map((v) => v.version));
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
			// A plugin with a record keeps the result of a tag with no marmot-plugin.yaml, so only tags still
			// waiting for an image cost it anything on the next run.
			const waitsForImage = record ? releases.some((r) => r.manifest !== null && !r.digest) : releases.length > 0;
			if (waitsForImage && releases.every((r) => !r.digest)) {
				const misses = (s.misses ?? 0) + 1;
				repoState.set(repo.id, { ...s, misses, next_check: backoffUntil(now, misses, record ? MAX_RECORD_BACKOFF_MS : MAX_BACKOFF_MS) });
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
				readme,
				// When it was checked before this run, so that a repository whose releases were not all
				// checked can keep its place at the front of the queue.
				checked_before: checkedBefore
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
		return !ownerTooYoung(owner.id);
	}

	/** When an owner known from the state turns minOwnerAgeDays old, if that is still to come. */
	function ownerTooYoung(ownerId) {
		const created = Date.parse(owners.get(ownerId)?.created_at ?? '');
		if (Number.isNaN(created)) return null;
		const oldEnough = created + minOwnerAgeDays * DAY;
		return oldEnough > now.getTime() ? new Date(oldEnough).toISOString() : null;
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
		const passOneBudget = Math.floor(client.state.budget * (1 - searchReserve));
		let waiting = 0;
		for (const [i, item] of first.entries()) {
			if (item.id !== undefined && visited.has(item.id)) continue;
			if (item.id !== undefined && waitingUntil(item.id)) {
				skip(item.label, `its new tags had no image; next checked after ${waitingUntil(item.id)}`);
				continue;
			}
			if (client.state.used > 0 && client.state.used + perRepoRequests > passOneBudget) {
				// The rest keep their places at the front of the queue for the next run.
				waiting = first.length - i;
				break;
			}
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
			if (waitingUntil(repo.id)) {
				skip(repo.full_name, `its new tags had no image; next checked after ${waitingUntil(repo.id)}`);
				continue;
			}
			await visit(repo, { oci: knownOCI.get(repo.full_name.toLowerCase()) ?? defaultOCI(repo.full_name) });
		}
		client.limit(Infinity);
		if (waiting) log(`${waiting} listed or known repositories wait for the next run, leaving ${client.state.budget - client.state.used} requests for new ones`);

		// Pass two: what the topic search finds that pass one did not visit.
		const found = await github.searchTopic(TOPIC, SEARCH_MAX);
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
				const next = waitingUntil(r.id);
				if (next) skip(r.full_name, `waits until ${next}`);
				return !next;
			})
			.filter((r) => {
				const until = established.has(r.owner?.id) ? null : ownerTooYoung(r.owner?.id);
				if (until) skip(r.full_name, `its owner's GitHub account is less than ${minOwnerAgeDays} days old`);
				return !until;
			})
			// Never checked first, then checked longest ago; the oldest repository first among equals.
			.sort((a, b) => lastChecked(a.id).localeCompare(lastChecked(b.id)) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.id - b.id)
			.slice(0, maxRepos);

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
					// It is not looked at again until the account is old enough, or, when the account could not
					// be matched to the owner, for longer each time.
					const s = repoState.get(repo.id) ?? {};
					const misses = (s.misses ?? 0) + 1;
					const until = ownerTooYoung(ownerId);
					repoState.set(repo.id, until ? { ...s, next_check: until } : { ...s, misses, next_check: backoffUntil(now, misses) });
					continue;
				}
				newOwners.add(ownerId);
			}
			perOwnerCount.set(ownerId, n);
			client.limit(perRepoRequests);
			await visit(repo, { oci: defaultOCI(repo.full_name) });
		}
	} catch (err) {
		if (!isStop(err)) throw err;
		out.incomplete = err.message;
		log(err.message);
	} finally {
		client.limit(Infinity);
	}

	// The state keeps what can be visited again: records, known.yaml entries, what the search found and
	// every repository still waiting, so that a wait is not forgotten when a search misses it.
	const keep = new Set([...byId.keys(), ...visited, ...seenInSearch, ...[...repoState.keys()].filter(waitingUntil)]);
	const repositories = {};
	for (const [id, s] of [...repoState].sort((a, b) => a[0] - b[0])) if (keep.has(id) || known.some((k) => k.repository?.toLowerCase() === String(s.full_name ?? '').toLowerCase())) repositories[id] = s;
	const ownerIds = new Set(Object.values(repositories).map((s) => s.owner_id));
	const ownersOut = {};
	for (const [id, o] of [...owners].sort((a, b) => a[0] - b[0])) if (ownerIds.has(id)) ownersOut[id] = o;
	out.state = { repositories, owners: ownersOut };
	return out;
}

/**
 * The crawl state after the checks: each repository in deferred, the IDs of those whose releases were
 * not all checked, goes back to when it was checked before this run, as the crawl recorded it, so it
 * is first in the next run instead of last.
 */
export function deferInState(state, crawled, deferred) {
	const repositories = { ...(state.repositories ?? {}) };
	const ids = new Set(deferred);
	for (const c of crawled.repositories ?? []) {
		const id = c.repository?.id;
		if (!ids.has(id) || !repositories[id]) continue;
		repositories[id] = { ...repositories[id], last_checked: c.checked_before ?? '' };
	}
	return { ...state, repositories };
}

/**
 * The crawl state after the records are built: a new repository turned away because another holds
 * the plugin path it names waits longer each time, so it does not take a check every run. A
 * repository that has a record of its own is not held back.
 */
export function backOffClashes(state, clashes, now = new Date()) {
	const repositories = { ...(state.repositories ?? {}) };
	for (const c of clashes) {
		const s = repositories[c.repository_id];
		if (!c.new || !s) continue;
		const clashCount = (s.clashes ?? 0) + 1;
		repositories[c.repository_id] = { ...s, clashes: clashCount, next_check: backoffUntil(now, clashCount) };
	}
	return { ...state, repositories };
}
