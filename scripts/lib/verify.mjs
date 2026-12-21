// Checks each crawled release with `marmot plugins check-release --json`, the verifier Marmot itself uses:
// the manifest, the Sigstore signature and identity, and the permissions each binary embeds. It
// never runs a plugin binary.

import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from 'js-yaml';

const FULL_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const OCI_RE = /^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9._/-]+$/;
const DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const WORKFLOW_RE = /^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/;

/** How many runs a release whose image cannot be read stays pending before it is marked failing. */
export const MAX_ATTEMPTS = 5;

/** The longest display name and description the registry keeps, in characters; longer ones are cut. */
export const MAX_DISPLAY_NAME = 60;
export const MAX_DESCRIPTION = 300;

/** The longest marmot_version constraint the registry keeps, in characters. */
export const MAX_MARMOT_VERSION = 100;
/** The most problems and warnings kept for one release, and the longest message or fix, in characters. */
export const MAX_PROBLEMS = 20;
export const MAX_PROBLEM_TEXT = 500;

// One comparison of a semver constraint as Marmot reads them: an operator, then a version whose parts may be x or *.
const PART = '(?:0|[1-9][0-9]{0,8}|[xX*])';
const VERSION = `v?${PART}(?:\\.${PART}){0,2}(?:-[0-9A-Za-z.-]{1,40})?`;
const COMPARISON_RE = new RegExp(`^(?:(?:[<>]=?|=|!=|~>?|\\^)\\s*)?${VERSION}$`);
const RANGE_RE = new RegExp(`^${VERSION} - ${VERSION}$`);

/** Whether value is a semver constraint of the shape Marmot accepts for marmot_version, short enough to list. */
export function validMarmotVersion(value) {
	if (typeof value !== 'string' || value.length > MAX_MARMOT_VERSION || !value.trim()) return false;
	return value.split('||').every((alt) => {
		const a = alt.trim();
		if (RANGE_RE.test(a)) return true;
		const parts = a.split(/\s*,\s*|\s+(?=[<>=!~^])/).filter(Boolean);
		return parts.length > 0 && parts.every((c) => COMPARISON_RE.test(c));
	});
}

/** problems or warnings as marmot plugins check-release reports them, at most MAX_PROBLEMS, each field cut to MAX_PROBLEM_TEXT. */
function capProblems(list) {
	if (!Array.isArray(list)) return [];
	return list.slice(0, MAX_PROBLEMS).map((p) => {
		const out = {};
		for (const [k, v] of Object.entries(p ?? {})) if (typeof v === 'string') out[k] = capText(v, k === 'code' || k === 'check' ? 40 : MAX_PROBLEM_TEXT);
		return out;
	});
}

/** value trimmed and cut to at most max characters, ending in an ellipsis when cut; null for anything but text. */
export function capText(value, max) {
	if (typeof value !== 'string') return null;
	const chars = [...value.trim()];
	return chars.length <= max ? chars.join('') : chars.slice(0, max - 1).join('').trimEnd() + '…';
}

/** Runs the marmot CLI and returns its JSON report; exit code 6 (a check failed) still has one. */
export function marmotRunner({ bin = 'marmot', extraArgs = [], timeoutMs = 90_000 } = {}) {
	return (args) =>
		new Promise((resolve, reject) => {
			execFile(bin, [...args, ...extraArgs], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
				try {
					resolve(JSON.parse(stdout));
				} catch {
					reject(new Error(`marmot plugins check-release gave no report: ${err?.message ?? ''} ${String(stderr).slice(0, 500)}`));
				}
			});
		});
}

function problem(code, check, message, fix) {
	return { code, check, message, fix };
}

/**
 * Checks one release. repo is the crawled repository, release the crawled release, workflow the
 * workflow file earlier releases were signed by (empty for a first release).
 */
export async function verifyRelease({ run, repo, oci, release, workflow, maxBinaryBytes, attempts = 0 }) {
	const base = { version: release.version, digest: release.digest ?? null, attempts: 0 };
	if (!FULL_NAME_RE.test(repo.full_name) || !OCI_RE.test(oci) || (workflow && !WORKFLOW_RE.test(workflow))) {
		throw new Error(`refusing to check ${repo.full_name}: unexpected repository, image or workflow name`);
	}
	if (release.manifest === null) {
		return {
			...base,
			checks: { manifest: 'fail', signature: 'skipped', permissions: 'skipped' },
			problems: [problem('manifest-missing', 'manifest', `The repository has no marmot-plugin.yaml at ${release.tag}.`, 'Add marmot-plugin.yaml beside main.go, as the plugin template does, and release a new version.')],
			warnings: []
		};
	}
	if (!release.digest || !DIGEST_RE.test(release.digest)) {
		return pending(base, attempts, `There is no image ${oci}:${release.tag} that can be pulled without signing in.`);
	}

	const dir = mkdtempSync(join(tmpdir(), 'marmot-registry-'));
	try {
		const manifestPath = join(dir, 'marmot-plugin.yaml');
		writeFileSync(manifestPath, release.manifest);
		const args = ['plugins', 'check-release', `${oci}@${release.digest}`, '--repo', repo.full_name, '--owner-id', String(repo.owner_id), '--repository-id', String(repo.id), '--manifest', manifestPath, '--max-binary-bytes', String(maxBinaryBytes), '--json'];
		if (workflow) args.push('--workflow', workflow);
		const report = await run(args);
		const problems = capProblems(report.problems);
		const checks = { manifest: 'skipped', signature: 'skipped', permissions: 'skipped', ...(report.checks ?? {}) };
		if (problems.length && problems.every((p) => p.code === 'image-unavailable')) {
			return pending(base, attempts, problems[0].message);
		}
		if (report.version && report.version !== release.version) {
			problems.push(problem('version-tag', 'manifest', `The tag ${release.tag} holds an image that says it is version ${report.version}.`, 'Release each version from its own tag, v<version>, with the plugin release action.'));
			checks.manifest = 'fail';
		}
		let manifest = {};
		try {
			manifest = load(report.manifest ?? release.manifest) ?? {};
		} catch {
			// The check has already said what is wrong with it.
		}
		const marmotVersion = report.marmot_version ?? null;
		if (marmotVersion !== null && !validMarmotVersion(marmotVersion)) {
			problems.push(problem('manifest-invalid', 'manifest', `marmot_version is not a version constraint of at most ${MAX_MARMOT_VERSION} characters.`, 'Set marmot_version to a constraint such as ">=0.16.0" and release a new version.'));
			checks.manifest = 'fail';
		}
		const short = (v) => (typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v) ? v : null);
		return {
			...base,
			digest: report.digest ?? release.digest,
			category: short(manifest.category),
			icon: short(manifest.icon),
			name: report.name ?? null,
			display_name: capText(report.display_name, MAX_DISPLAY_NAME),
			description: capText(report.description, MAX_DESCRIPTION),
			marmot_version: validMarmotVersion(marmotVersion) ? marmotVersion.trim() : null,
			manifest: report.manifest ?? release.manifest,
			permissions: report.permissions ?? null,
			workflow: report.signature?.workflow ?? null,
			platforms: (report.platforms ?? []).map((p) => `${p.os}/${p.architecture}`),
			checks,
			problems,
			warnings: capProblems(report.warnings)
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * Checks up to maxChecks of the crawled releases, each repository's oldest first, so the first
 * release fixes the signing workflow the later ones are held to. records maps a repository ID to
 * its committed record. A release whose check throws is logged and recorded as pending, so it is
 * checked again on a later run, at most MAX_ATTEMPTS times, and the others go on. Returns
 * { verified, checks, deferred }, deferred being the IDs of the repositories with releases left for
 * the next run.
 */
export async function verifyCrawl({ crawl, records, run, maxChecks, maxBinaryBytes, log = () => {} }) {
	const verified = [];
	const deferred = [];
	let checks = 0;
	for (const repo of crawl.repositories) {
		const record = records.get(repo.repository.id);
		let workflow = record?.identity?.signer_workflow ?? null;
		for (const release of [...repo.releases].reverse()) {
			if (checks >= maxChecks) {
				deferred.push(repo.repository.id);
				break;
			}
			checks++;
			const attempts = record?.versions?.find((v) => v.version === release.version)?.attempts ?? 0;
			let result;
			try {
				result = await verifyRelease({ run, repo: repo.repository, oci: repo.oci, release, workflow, maxBinaryBytes, attempts });
			} catch (err) {
				log(`${repo.repository.full_name} ${release.version}: not checked, ${String(err.message).slice(0, 300)}`);
				result = pending({ version: release.version, digest: release.digest ?? null, attempts: 0 }, attempts, 'The registry could not finish checking this release.');
			}
			workflow ??= result.workflow && result.checks.signature === 'pass' ? result.workflow : null;
			verified.push({ repository_id: repo.repository.id, result });
			const state = result.checks.manifest === 'pending' ? 'pending' : result.problems.length ? `failed: ${result.problems.map((p) => p.code).join(', ')}` : 'passed';
			log(`${repo.repository.full_name} ${release.version}: ${state}`);
		}
	}
	return { verified, checks, deferred };
}

function pending(base, attempts, message) {
	const n = attempts + 1;
	if (n >= MAX_ATTEMPTS) {
		return {
			...base,
			checks: { manifest: 'fail', signature: 'skipped', permissions: 'skipped' },
			attempts: n,
			problems: [problem('image-unavailable', 'manifest', message, 'Push the release with the plugin release action and make the package public; the registry checks again when a new version is tagged.')],
			warnings: []
		};
	}
	return { ...base, attempts: n, checks: { manifest: 'pending', signature: 'pending', permissions: 'pending' }, problems: [], warnings: [], pending_reason: message };
}
