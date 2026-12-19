// Finds community plugin releases and writes build/community/crawl.json for verify-community.mjs.
// Reads every listed plugin's repository by ID and those in community/known.yaml, then searches
// GitHub for public repositories with the marmot-plugin topic, and reads each new version tag's
// marmot-plugin.yaml, README and image digest. Updates community/crawl-state.json, which orders the
// next run. Works without a token (GitHub allows 60 requests an hour) and with GITHUB_TOKEN. The
// crawl stops after COMMUNITY_CRAWL_SECONDS and saves what it found, well inside the job's timeout.
//
// Usage:
//   node scripts/crawl-community.mjs
//   COMMUNITY_BUDGET=400 COMMUNITY_MAX_REPOS=200 COMMUNITY_PER_OWNER=10 COMMUNITY_MAX_NEW_OWNERS=5 \
//     COMMUNITY_PER_REPO_REQUESTS=24 COMMUNITY_CRAWL_SECONDS=600 node scripts/crawl-community.mjs
//   COMMUNITY_FIXTURE=path/to/fixture.json node scripts/crawl-community.mjs   # GitHub answers from a file, for tests

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { load } from 'js-yaml';
import { createClient } from './lib/http.mjs';
import { createGitHub } from './lib/github.mjs';
import { crawl } from './lib/crawl.mjs';
import { parseModeration } from './lib/moderation.mjs';
import { readJSON, readRecords, writeJSON } from './lib/files.mjs';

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
	deadline: Date.now() + Number(env.COMMUNITY_CRAWL_SECONDS ?? 600) * 1000,
	...(env.COMMUNITY_FIXTURE ? { fetch: fixtureFetch(env.COMMUNITY_FIXTURE) } : {})
});
const github = createGitHub({ client, token: env.GITHUB_TOKEN });
const known = load(readFileSync(resolve(root, 'community', 'known.yaml'), 'utf8'))?.repositories ?? [];
const moderation = parseModeration(readFileSync(resolve(root, 'community', 'moderation.yaml'), 'utf8'));

const statePath = resolve(root, 'community', 'crawl-state.json');

const { state, ...result } = await crawl({
	github,
	client,
	known,
	moderation,
	records: readRecords(resolve(root, 'community')),
	state: readJSON(statePath, {}),
	maxRepos: Number(env.COMMUNITY_MAX_REPOS ?? 200),
	perOwner: Number(env.COMMUNITY_PER_OWNER ?? 10),
	maxNewOwners: Number(env.COMMUNITY_MAX_NEW_OWNERS ?? 5),
	perRepoRequests: Number(env.COMMUNITY_PER_REPO_REQUESTS ?? 24),
	log: (m) => console.log(m)
});
result.generated = new Date().toISOString();
result.requests = client.state.used;
writeJSON(resolve(root, 'build', 'community', 'crawl.json'), result);
writeJSON(statePath, state);
console.log(`Crawled ${result.repositories.length} repositories with ${client.state.used} requests${result.incomplete ? ` (stopped early: ${result.incomplete})` : ''}; skipped ${result.skipped.length}`);
