import { error } from '@sveltejs/kit';
import { asset } from '$app/paths';
import { PLUGIN_ID } from '$lib/community';
import type { CommunityPlugin, PluginStatus } from '$lib/types';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ params, fetch }) => {
	const id = `${params.namespace}/${params.name}`;
	if (!PLUGIN_ID.test(id)) throw error(404, `Plugin ${id} not found`);

	// The plugin's own entry, written by build-community.mjs beside the listing.
	const res = await fetch(asset(`/community/${id}.json`));
	if (!res.ok) throw error(404, `Plugin ${id} not found`);
	const plugin: CommunityPlugin = await res.json();

	// The README, rendered and sanitised by the build scripts. Optional.
	let docsHtml: string | null = null;
	try {
		const doc = await fetch(asset(`/docs/community/${id}.html`));
		if (doc.ok) docsHtml = await doc.text();
	} catch {
		// No README was published.
	}

	// Every release with its check results, yanked and failing ones included, for the Versions tab. Optional.
	let status: PluginStatus | null = null;
	try {
		const res = await fetch(asset(`/status/${id}.json`));
		if (res.ok) status = await res.json();
	} catch {
		// The listing's versions are shown instead.
	}

	return { plugin, docsHtml, status };
};
