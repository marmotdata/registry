import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { EntryGenerator } from './$types';

// Every listed plugin is prerendered, because the cards link from shadow DOM where the crawler
// cannot see them. The listing is read here, at build time, so it never ships with the page.
// community.json may not exist yet: then there are no entries.
export const entries: EntryGenerator = () => {
	const path = resolve('static/community.json');
	if (!existsSync(path)) return [];
	const list: unknown = JSON.parse(readFileSync(path, 'utf8'));
	return Array.isArray(list) ? list.map((p) => ({ namespace: String(p.namespace), name: String(p.name) })) : [];
};
