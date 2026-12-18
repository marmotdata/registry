// The GitHub API calls the community crawler makes. Works without a token (60 requests an hour)
// for local runs and with GITHUB_TOKEN in CI.

import { readText } from './http.mjs';

const API = 'https://api.github.com';
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_README_BYTES = 256 * 1024;

export function createGitHub({ client, token } = {}) {
	const headers = {
		accept: 'application/vnd.github+json',
		'x-github-api-version': '2022-11-28',
		'user-agent': 'marmot-plugin-registry',
		...(token ? { authorization: `Bearer ${token}` } : {})
	};
	async function json(path, { allow404 = false } = {}) {
		const res = await client.request(API + path, { headers });
		if (allow404 && res.status === 404) return null;
		if (!res.ok) throw new Error(`GitHub ${path}: ${res.status}`);
		return JSON.parse(await readText(res, 4 * 1024 * 1024));
	}
	async function file(path, maxBytes) {
		const body = await json(path, { allow404: true });
		if (!body || body.type !== 'file' || body.encoding !== 'base64') return null;
		if (body.size > maxBytes) throw new Error(`${body.path} is ${body.size} bytes, more than ${maxBytes}`);
		return Buffer.from(body.content, 'base64').toString('utf8');
	}
	return {
		/** Public repositories with the topic, most recently pushed first, up to max. */
		async searchTopic(topic, max) {
			const found = [];
			for (let page = 1; found.length < max && page <= 10; page++) {
				const body = await json(`/search/repositories?q=${encodeURIComponent(`topic:${topic} is:public`)}&sort=updated&per_page=100&page=${page}`);
				found.push(...(body.items ?? []));
				if ((body.items ?? []).length < 100) break;
			}
			return found.slice(0, max);
		},
		repository: (fullName) => json(`/repos/${fullName}`, { allow404: true }),
		/** A repository by its numeric ID, which survives renames and transfers. */
		repositoryById: (id) => json(`/repositories/${Number(id)}`, { allow404: true }),
		/** A user or organisation account, for its creation date. */
		account: (login) => json(`/users/${encodeURIComponent(login)}`, { allow404: true }),
		tags: (fullName) => json(`/repos/${fullName}/tags?per_page=100`),
		manifest: (fullName, ref) => file(`/repos/${fullName}/contents/marmot-plugin.yaml?ref=${encodeURIComponent(ref)}`, MAX_MANIFEST_BYTES),
		readme: (fullName, ref) => file(`/repos/${fullName}/readme?ref=${encodeURIComponent(ref)}`, MAX_README_BYTES)
	};
}
