// A small HTTP client for the community crawler: a per-run request budget shared by every host,
// an optional cap for the repository being crawled, retries with backoff on server errors and rate
// limits, and a fetch that tests replace.

export class BudgetExhausted extends Error {
	constructor() {
		super('the request budget for this run is spent; the rest waits for the next run');
	}
}

/** One repository used up its share of the run's requests; the crawler moves on to the next. */
export class RequestCapReached extends Error {
	constructor(cap) {
		super(`used its ${cap} requests for this run`);
	}
}

/** The crawl's time is up; the rest waits for the next run, so the job always saves what it found. */
export class TimeUp extends Error {
	constructor() {
		super('the time for this run is up; the rest waits for the next run');
	}
}

export class RateLimited extends Error {
	constructor(resetAt) {
		super(`rate limited until ${new Date(resetAt).toISOString()}; the rest waits for the next run`);
		this.resetAt = resetAt;
	}
}

const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));

/** deadline, a time in milliseconds, is when the client stops making requests; Infinity for never. */
export function createClient({ fetch = globalThis.fetch, budget = 400, sleep = sleepFor, maxWaitMs = 60_000, now = () => Date.now(), deadline = Infinity } = {}) {
	// scoped counts the requests since limit() was last called; cap is Infinity when nothing is scoped.
	const state = { used: 0, budget, scoped: 0, cap: Infinity };
	async function request(url, init = {}, attempt = 0) {
		if (now() >= deadline) throw new TimeUp();
		if (state.used >= state.budget) throw new BudgetExhausted();
		if (state.scoped >= state.cap) throw new RequestCapReached(state.cap);
		state.used++;
		state.scoped++;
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
			if (waitMs > maxWaitMs || attempt >= 2 || now() + waitMs >= deadline) throw new RateLimited(now() + Math.max(waitMs, 0));
			await sleep(Math.max(waitMs, 1000));
			return request(url, init, attempt + 1);
		}
		if (res.status >= 500 && attempt < 2) {
			await sleep(1000 * 2 ** attempt);
			return request(url, init, attempt + 1);
		}
		return res;
	}
	/** Caps the requests made from now on at cap, until the next call; limit(Infinity) lifts it. */
	function limit(cap) {
		state.scoped = 0;
		state.cap = cap;
	}
	return { request, limit, state };
}

/** Reads at most maxBytes of a response body as text, refusing more. */
export async function readText(res, maxBytes) {
	const length = Number(res.headers.get('content-length'));
	if (length > maxBytes) throw new Error(`answer is ${length} bytes, more than ${maxBytes}`);
	const buf = Buffer.from(await res.arrayBuffer());
	if (buf.length > maxBytes) throw new Error(`answer is more than ${maxBytes} bytes`);
	return buf.toString('utf8');
}
