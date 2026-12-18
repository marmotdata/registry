// A small HTTP client for the community crawler: a per-run request budget shared by every host,
// retries with backoff on server errors and rate limits, and a fetch that tests replace.

export class BudgetExhausted extends Error {
	constructor() {
		super('the request budget for this run is spent; the rest waits for the next run');
	}
}

export class RateLimited extends Error {
	constructor(resetAt) {
		super(`rate limited until ${new Date(resetAt).toISOString()}; the rest waits for the next run`);
		this.resetAt = resetAt;
	}
}

const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));

export function createClient({ fetch = globalThis.fetch, budget = 400, sleep = sleepFor, maxWaitMs = 60_000, now = () => Date.now() } = {}) {
	const state = { used: 0, budget };
	async function request(url, init = {}, attempt = 0) {
		if (state.used >= state.budget) throw new BudgetExhausted();
		state.used++;
		let res;
		try {
			res = await fetch(url, { ...init, redirect: init.redirect ?? 'follow', signal: AbortSignal.timeout(30_000) });
		} catch (err) {
			if (attempt < 2) {
				await sleep(1000 * 2 ** attempt);
				return request(url, init, attempt + 1);
			}
			throw err;
		}
		const remaining = res.headers.get('x-ratelimit-remaining');
		const limited = res.status === 429 || (res.status === 403 && (remaining === '0' || res.headers.get('retry-after')));
		if (limited) {
			const retryAfter = Number(res.headers.get('retry-after'));
			const reset = Number(res.headers.get('x-ratelimit-reset'));
			const waitMs = retryAfter > 0 ? retryAfter * 1000 : reset > 0 ? reset * 1000 - now() : 60_000;
			if (waitMs > maxWaitMs || attempt >= 2) throw new RateLimited(now() + Math.max(waitMs, 0));
			await sleep(Math.max(waitMs, 1000));
			return request(url, init, attempt + 1);
		}
		if (res.status >= 500 && attempt < 2) {
			await sleep(1000 * 2 ** attempt);
			return request(url, init, attempt + 1);
		}
		return res;
	}
	return { request, state };
}

/** Reads at most maxBytes of a response body as text, refusing more. */
export async function readText(res, maxBytes) {
	const length = Number(res.headers.get('content-length'));
	if (length > maxBytes) throw new Error(`answer is ${length} bytes, more than ${maxBytes}`);
	const buf = Buffer.from(await res.arrayBuffer());
	if (buf.length > maxBytes) throw new Error(`answer is more than ${maxBytes} bytes`);
	return buf.toString('utf8');
}
