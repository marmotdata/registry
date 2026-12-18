// Helpers shared by the registry listing, the community plugin page and the status page.

import type { CommunitySummary, Plugin } from '$lib/types';

/** A plugin as the listing shows it. Community entries keep their source record. */
export type ListedPlugin = Plugin & { community?: CommunitySummary };

export const REPORT_REPO = 'https://github.com/marmotdata/registry';

/** The third-party notice shown above community listings and on every community plugin page. Marmot's console, CLI and docs say the same words. */
export const COMMUNITY_NOTICE =
	'Community plugins are published by their authors, not the Marmot project. The Marmot project does not review, maintain or support them and is not responsible for what they do. Marmot checks each release\'s signature and runs it in a sandbox, but read its permissions and source before you install it.';

/** The short form of the notice, for a community plugin's card. */
export function publishedBy(owner: string): string {
	return `Published by ${owner}, not the Marmot project.`;
}

/** A plugin's active install count as a card shows it, such as "100+ active installs"; null when it has fewer than 10 or none are counted. The figure orders the listing and is never a sign of trust. */
export function activeInstalls(bucket: string | null | undefined): string | null {
	return bucket ? `${bucket} active installs` : null;
}

/** Plugin ids as the status page accepts them: owner/name, lower case. */
export const PLUGIN_ID = /^[a-z0-9-]+\/[a-z0-9-]+$/;

/** Fits a community plugin into the listing's shape so search, facets and sort treat it like any other. */
export function toListing(c: CommunitySummary): ListedPlugin {
	return {
		namespace: c.namespace,
		name: c.name,
		display_name: c.display_name,
		description: c.description,
		icon: c.icon ?? '',
		category: c.category,
		status: null,
		features: [],
		official: false,
		source: c.repository?.url ?? null,
		latest_version: c.latest_version,
		versions: [],
		advisories: [],
		community: c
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
