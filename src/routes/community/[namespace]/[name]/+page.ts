import { error } from '@sveltejs/kit';
import { asset } from '$app/paths';
import type { CommunityPlugin } from '$lib/types';
import type { EntryGenerator, PageLoad } from './$types';

// community.json may not exist yet, so it is globbed rather than imported: a missing file gives no
// entries instead of a failed build. Every entry is listed because the cards link from shadow DOM.
const files = import.meta.glob<CommunityPlugin[]>('/static/community.json', { eager: true, import: 'default' });

export const entries: EntryGenerator = () => {
	const list = Object.values(files)[0];
	return Array.isArray(list) ? list.map((p) => ({ namespace: p.namespace, name: p.name })) : [];
};

export const load: PageLoad = async ({ params, parent, fetch }) => {
	const { communityPlugins } = await parent();
	const plugin = communityPlugins.find((p) => p.namespace === params.namespace && p.name === params.name);
	if (!plugin) throw error(404, `Plugin ${params.namespace}/${params.name} not found`);

	// The README, rendered and sanitised by the build scripts. Optional.
	let docsHtml: string | null = null;
	try {
		const res = await fetch(asset(`/docs/community/${plugin.namespace}/${plugin.name}.html`));
		if (res.ok) docsHtml = await res.text();
	} catch {
		// No README was published.
	}

	return { plugin, docsHtml };
};
