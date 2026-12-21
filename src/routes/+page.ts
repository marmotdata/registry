import { asset } from '$app/paths';
import type { CommunitySummary } from '$lib/types';
import type { PageLoad } from './$types';

// Only the listing shows every community plugin, so only it reads community.json; each plugin's page
// reads its own entry.
export const load: PageLoad = async ({ fetch }) => ({ communityPlugins: await loadCommunity(fetch) });

// community.json is written only once the registry lists a community plugin. A missing or
// unreadable file means there are none yet.
async function loadCommunity(fetch: typeof globalThis.fetch): Promise<CommunitySummary[]> {
	try {
		const res = await fetch(asset('/community.json'));
		if (!res.ok) return [];
		const list: unknown = await res.json();
		return Array.isArray(list) ? (list as CommunitySummary[]) : [];
	} catch {
		return [];
	}
}
