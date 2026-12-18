// Finds community plugin releases: repositories with the marmot-plugin topic or listed in
// community/known.yaml, their version tags, the marmot-plugin.yaml at each new tag and the digest
// the tag's image has. Nothing is trusted here; verify-community.mjs checks every release.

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

/**
 * Crawls once. records are the committed community records, used to skip versions already
 * checked and to visit the repositories checked longest ago first.
 */
export async function crawl({ github, client, known = [], moderation, records = [], maxRepos = 200, perOwner = 10, maxNewReleases = 3, log = () => {} }) {
	const out = { repositories: [], skipped: [], incomplete: null };
	const byId = new Map(records.map((r) => [r.repository.id, r]));
	try {
		const found = await github.searchTopic(TOPIC, maxRepos);
		const knownOCI = new Map();
		for (const k of known) {
			if (!FULL_NAME_RE.test(k.repository ?? '')) {
				out.skipped.push({ repository: k.repository, reason: 'known.yaml entry is not <owner>/<repo>' });
				continue;
			}
			if (k.oci !== undefined && !OCI_RE.test(k.oci)) {
				out.skipped.push({ repository: k.repository, reason: 'known.yaml oci is not an image repository' });
				continue;
			}
			if (k.oci) knownOCI.set(k.repository.toLowerCase(), k.oci);
			if (!found.some((r) => r.full_name.toLowerCase() === k.repository.toLowerCase())) {
				const repo = await github.repository(k.repository);
				if (repo) found.push(repo);
				else out.skipped.push({ repository: k.repository, reason: 'not found' });
			}
		}

		const perOwnerCount = new Map();
		const candidates = found
			.filter((r) => {
				const reason = r.private ? 'private' : r.archived ? 'archived' : r.disabled ? 'disabled' : blockedPublisher(moderation, r.owner?.id) ? 'publisher blocked' : null;
				if (reason) out.skipped.push({ repository: r.full_name, reason });
				return !reason;
			})
			// Repositories never checked first, then those checked longest ago, so a large crawl is spread over runs.
			.sort((a, b) => (byId.get(a.id)?.last_checked ?? '').localeCompare(byId.get(b.id)?.last_checked ?? ''))
			.filter((r) => {
				const n = (perOwnerCount.get(r.owner.id) ?? 0) + 1;
				perOwnerCount.set(r.owner.id, n);
				if (n > perOwner) out.skipped.push({ repository: r.full_name, reason: `more than ${perOwner} repositories from one owner in a run` });
				return n <= perOwner;
			});

		for (const repo of candidates) {
			const record = byId.get(repo.id);
			const oci = knownOCI.get(repo.full_name.toLowerCase()) ?? defaultOCI(repo.full_name);
			const seen = new Set((record?.versions ?? []).filter((v) => v.digest && v.checks?.manifest !== 'pending').map((v) => v.version));
			const tags = (await github.tags(repo.full_name))
				.map((t) => ({ tag: t.name, version: TAG_RE.exec(t.name)?.[1] }))
				.filter((t) => t.version)
				.sort((a, b) => compareVersions(b.version, a.version));
			const fresh = tags.filter((t) => !seen.has(t.version)).slice(0, maxNewReleases);
			const releases = [];
			for (const t of fresh) {
				const manifest = await github.manifest(repo.full_name, t.tag);
				const digest = manifest === null ? null : await resolveDigest(client, oci, t.tag);
				releases.push({ version: t.version, tag: t.tag, manifest, digest });
			}
			const newest = fresh[0]?.tag;
			const readme = newest ? await github.readme(repo.full_name, newest) : null;
			out.repositories.push({
				repository: {
					full_name: repo.full_name,
					url: repo.html_url,
					id: repo.id,
					owner: repo.owner.login,
					owner_id: repo.owner.id,
					stars: repo.stargazers_count ?? 0,
					description: repo.description ?? ''
				},
				oci,
				releases,
				readme: readme === null ? null : { ref: newest, text: readme }
			});
			log(`${repo.full_name}: ${releases.length} new release${releases.length === 1 ? '' : 's'}`);
		}
	} catch (err) {
		if (!(err instanceof BudgetExhausted || err instanceof RateLimited)) throw err;
		out.incomplete = err.message;
		log(err.message);
	}
	return out;
}
