// community/moderation.yaml: the hand-edited statements the Marmot project makes against community
// plugins and their publishers. It is read twice: build-index.mjs turns it into the signed index's
// community_blocks, which running Marmots act on, and build-community.mjs uses it to delist and yank
// in the registry listing.

import { load } from 'js-yaml';
import { constraint } from '../semver.mjs';

export const ID_RE = /^[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9][a-z0-9-]{1,38}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const SEVERITIES = new Set(['low', 'moderate', 'high', 'critical']);

function positiveInteger(value, where) {
	if (!Number.isSafeInteger(value) || value <= 0) {
		throw new Error(`${where} must be a numeric GitHub ID, such as 4411`);
	}
	return value;
}

function text(value, where, required = true) {
	if (value === undefined || value === null || value === '') {
		if (required) throw new Error(`${where} is required`);
		return undefined;
	}
	if (typeof value !== 'string') throw new Error(`${where} must be text`);
	return value.trim();
}

/** Parses and checks moderation.yaml, throwing on anything a running Marmot would read wrongly. */
export function parseModeration(source) {
	const src = (typeof source === 'string' ? load(source) : source) ?? {};
	if (typeof src !== 'object' || Array.isArray(src)) throw new Error('moderation.yaml must be a mapping');
	for (const key of Object.keys(src)) {
		if (!['publishers', 'plugins'].includes(key)) throw new Error(`moderation.yaml: unknown key ${key}`);
	}
	const publishers = (src.publishers ?? []).map((p, i) => ({
		owner_id: positiveInteger(p?.owner_id, `publishers[${i}].owner_id`),
		reason: text(p?.reason, `publishers[${i}].reason`)
	}));
	const plugins = {};
	for (const [id, p] of Object.entries(src.plugins ?? {})) {
		if (!ID_RE.test(id)) throw new Error(`plugins.${id}: write the plugin as <owner>/<name> in lower case`);
		const where = `plugins.${id}`;
		const entry = {};
		if (p?.repository_id !== undefined) entry.repository_id = positiveInteger(p.repository_id, `${where}.repository_id`);
		if (p?.delisted !== undefined) {
			if (typeof p.delisted !== 'boolean') throw new Error(`${where}.delisted must be true or false`);
			if (p.delisted) entry.delisted = true;
		}
		const reason = text(p?.reason, `${where}.reason`, !!entry.delisted);
		if (reason) entry.reason = reason;
		const yanked = (p?.yanked ?? []).map((y, i) => {
			const w = `${where}.yanked[${i}]`;
			const version = String(y?.version ?? '');
			if (!VERSION_RE.test(version)) throw new Error(`${w}.version must be a version such as 0.2.0`);
			const out = { version };
			if (y.digest !== undefined) {
				if (!DIGEST_RE.test(y.digest)) throw new Error(`${w}.digest must be sha256:<64 hex>`);
				out.digest = y.digest;
			}
			if (y.block !== undefined) {
				if (typeof y.block !== 'boolean') throw new Error(`${w}.block must be true or false`);
				if (y.block) out.block = true;
			}
			// A block stops running copies of the version, so it must name the digest it blocks.
			if (out.block && !out.digest) throw new Error(`${w}: a version yanked with block: true must name its digest`);
			const r = text(y.reason, `${w}.reason`);
			if (r) out.reason = r;
			return out;
		});
		if (yanked.length) entry.yanked = yanked;
		const advisories = (p?.advisories ?? []).map((a, i) => {
			const w = `${where}.advisories[${i}]`;
			for (const field of ['id', 'severity', 'affected', 'fixed', 'summary']) {
				if (!a?.[field]) throw new Error(`${w} is missing ${field}`);
			}
			if (!SEVERITIES.has(a.severity)) throw new Error(`${w}.severity must be low, moderate, high or critical`);
			if (constraint(a.affected)(String(a.fixed))) throw new Error(`${w} says its fixed version ${a.fixed} is affected`);
			return {
				id: String(a.id),
				severity: a.severity,
				affected: String(a.affected),
				fixed: String(a.fixed),
				summary: String(a.summary),
				...(a.url ? { url: String(a.url) } : {}),
				...(a.published ? { published: new Date(a.published).toISOString() } : {})
			};
		});
		if (advisories.length) entry.advisories = advisories;
		plugins[id] = entry;
	}
	return { publishers, plugins };
}

/** The signed index's community_blocks, or undefined when there is nothing to say. Only negative statements: never a version list or a trusted digest. */
export function communityBlocks(moderation) {
	const publishers = moderation.publishers.map((p) => ({ owner_id: p.owner_id, reason: p.reason }));
	const plugins = {};
	for (const id of Object.keys(moderation.plugins).sort()) {
		const p = moderation.plugins[id];
		const out = {
			...(p.repository_id ? { repository_id: p.repository_id } : {}),
			...(p.delisted ? { delisted: true } : {}),
			...(p.reason ? { reason: p.reason } : {}),
			...(p.yanked?.length ? { yanked: p.yanked } : {}),
			...(p.advisories?.length ? { advisories: p.advisories } : {})
		};
		if (Object.keys(out).length) plugins[id] = out;
	}
	if (!publishers.length && !Object.keys(plugins).length) return undefined;
	return {
		...(publishers.length ? { publishers } : {}),
		...(Object.keys(plugins).length ? { plugins } : {})
	};
}

/** Whether the owner with this numeric ID is blocked, and why. */
export function blockedPublisher(moderation, ownerId) {
	return moderation.publishers.find((p) => p.owner_id === ownerId) ?? null;
}
