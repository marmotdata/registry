// Finds community plugin releases and writes build/community/crawl.json for verify-community.mjs.
// Searches GitHub for public repositories with the marmot-plugin topic, adds those in
// community/known.yaml, and reads each new version tag's marmot-plugin.yaml, README and image
// digest. Works without a token (GitHub allows 60 requests an hour) and with GITHUB_TOKEN.
//
// Usage:
//   node scripts/crawl-community.mjs
//   COMMUNITY_BUDGET=400 COMMUNITY_MAX_REPOS=200 COMMUNITY_PER_OWNER=10 node scripts/crawl-community.mjs
//   COMMUNITY_FIXTURE=path/to/fixture.json node scripts/crawl-community.mjs   # GitHub answers from a file, for tests

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { load } from 'js-yaml';
import { createClient } from './lib/http.mjs';
import { createGitHub } from './lib/github.mjs';
import { crawl } from './lib/crawl.mjs';
import { parseModeration } from './lib/moderation.mjs';
import { readRecords, writeJSON } from './lib/files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

/** A fetch that answers GitHub API calls from a JSON file of {"<METHOD> <url>": {status, headers, body}}, so the crawler runs without GitHub; image registries are still asked. */
function fixtureFetch(path) {
	const answers = JSON.parse(readFileSync(path, 'utf8'));
	return async (url, init = {}) => {
		if (!url.startsWith('https://api.github.com/')) return fetch(url, init);
		const key = `${init.method ?? 'GET'} ${url}`;
		const a = answers[key];
		if (!a) return new Response('not in fixture', { status: 404 });
		const body = typeof a.body === 'string' ? a.body : a.body === undefined ? null : JSON.stringify(a.body);
		return new Response(init.method === 'HEAD' ? null : body, { status: a.status ?? 200, headers: a.headers ?? {} });
	};
}

const client = createClient({
	budget: Number(env.COMMUNITY_BUDGET ?? 400),
	...(env.COMMUNITY_FIXTURE ? { fetch: fixtureFetch(env.COMMUNITY_FIXTURE) } : {})
});
const github = createGitHub({ client, token: env.GITHUB_TOKEN });
const known = load(readFileSync(resolve(root, 'community', 'known.yaml'), 'utf8'))?.repositories ?? [];
const moderation = parseModeration(readFileSync(resolve(root, 'community', 'moderation.yaml'), 'utf8'));

const result = await crawl({
	github,
	client,
	known,
	moderation,
	records: readRecords(resolve(root, 'community')),
	maxRepos: Number(env.COMMUNITY_MAX_REPOS ?? 200),
	perOwner: Number(env.COMMUNITY_PER_OWNER ?? 10),
	log: (m) => console.log(m)
});
result.generated = new Date().toISOString();
result.requests = client.state.used;
writeJSON(resolve(root, 'build', 'community', 'crawl.json'), result);
console.log(`Crawled ${result.repositories.length} repositories with ${client.state.used} requests${result.incomplete ? ` (stopped early: ${result.incomplete})` : ''}; skipped ${result.skipped.length}`);
