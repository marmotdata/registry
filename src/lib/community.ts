// Helpers shared by the registry listing, the community plugin page and the status page.

import type { CommunitySummary, Plugin } from '$lib/types';

/** A plugin as the listing shows it. Community entries keep their source record, and namesOfficial says their name matches an official plugin's. */
export type ListedPlugin = Plugin & { community?: CommunitySummary; namesOfficial?: boolean };

/**
 * The icon key a community plugin is drawn with: always none, so it gets the neutral plugin glyph.
 * A manifest's icon is only a key, and any key the registry knows is a vendor's or Marmot's own
 * mark, which no community plugin may borrow. Community plugins have no way to ship an icon file of
 * their own yet; when they do, it is drawn instead.
 */
export function communityIcon(_c: Pick<CommunitySummary, 'icon'>): string {
	return '';
}

/** A name reduced to its letters and digits, in lower case, so "Postgre SQL" and "postgresql" compare equal. */
function nameKey(name: string | null | undefined): string {
	return (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The names of the official plugins, reduced as community names are compared with them. */
export function officialNames(plugins: Pick<Plugin, 'name' | 'display_name' | 'official'>[]): Set<string> {
	const names = new Set<string>();
	for (const p of plugins) {
		if (!p.official) continue;
		for (const n of [p.name, p.display_name]) if (nameKey(n)) names.add(nameKey(n));
	}
	return names;
}

export const REPORT_REPO = 'https://github.com/marmotdata/registry';

/** The third-party notice shown above community listings and on every community plugin page. Marmot's console, CLI and docs say the same words. */
export const COMMUNITY_NOTICE =
	'Community plugins are published by their authors, not the Marmot project. The Marmot project does not review, maintain or support them and is not responsible for what they do. Marmot checks each release\'s signature and runs it in a sandbox, but read its permissions and source before you install it.';

/** The short form of the notice, for a community plugin's card. */
export function publishedBy(owner: string): string {
	return `Published by ${owner}, not the Marmot project.`;
}

/** A plugin's total install count as a card shows it, such as "100+ installs"; null when it has fewer than 10 or none are counted. The figure orders the listing and is never a sign of trust. */
export function totalInstalls(bucket: string | null | undefined): string | null {
	return bucket ? `${bucket} installs` : null;
}

/** A plugin's total install count as its page shows it, such as "100+", or "Fewer than 10". */
export function installsValue(bucket: string | null | undefined): string {
	return bucket || 'Fewer than 10';
}

/** Plugin ids as the status page accepts them: owner/name, lower case. */
export const PLUGIN_ID = /^[a-z0-9-]+\/[a-z0-9-]+$/;

/** Fits a community plugin into the listing's shape so search, facets and sort treat it like any other. */
export function toListing(c: CommunitySummary, official: Set<string> = new Set()): ListedPlugin {
	return {
		namespace: c.namespace,
		name: c.name,
		display_name: c.display_name,
		description: c.description,
		icon: communityIcon(c),
		category: c.category,
		status: null,
		features: [],
		official: false,
		source: c.repository?.url ?? null,
		latest_version: c.latest_version,
		versions: [],
		advisories: [],
		community: c,
		namesOfficial: official.has(nameKey(c.display_name)) || official.has(nameKey(c.name))
	};
}

export function communityPath(c: { namespace: string; name: string }): string {
	return `/community/${c.namespace}/${c.name}`;
}

/** The status page for a plugin. A directory index, so it sits beside the status JSON files. */
export function statusPath(id: string): string {
	return `/status/?plugin=${encodeURIComponent(id)}`;
}

export function reportUrl(id: string): string {
	const title = encodeURIComponent(`Report: ${id}`);
	return `${REPORT_REPO}/issues/new?template=report-plugin.yml&title=${title}&plugin=${encodeURIComponent(id)}`;
}

/** sha256:abcdef0123… shortened to the algorithm and twelve hex digits. */
export function shortDigest(digest: string): string {
	const [algo, hex] = digest.includes(':') ? digest.split(':', 2) : ['', digest];
	const short = hex.length > 12 ? `${hex.slice(0, 12)}…` : hex;
	return algo ? `${algo}:${short}` : short;
}

export function formatDate(iso: string | null | undefined): string {
	if (!iso) return 'Unknown';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
