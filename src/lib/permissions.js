// Plain-language lines for what a community plugin asks for. The wording matches the Marmot console
// (its community_perm_* strings), so keep the two in step. Plain JavaScript with JSDoc types so the
// table test runs under node --test with no build step.

/** @typedef {import('./types').CommunityPermissions} CommunityPermissions */
/** @typedef {import('./types').NetworkPermission} NetworkPermission */
/** @typedef {import('./types').SignInPermission} SignInPermission */

/** Shown when a version declares nothing. */
export const NOTHING_DECLARED = 'It asks for nothing beyond returning assets and lineage.';

/** Shown after the lines for every version, whatever it declares. */
export const SANDBOX_LINE =
	"It cannot read files on the Marmot server, see Marmot's environment or reach your private network unless you allow a host.";

/** Capabilities in the order the console lists them, with their lines. */
const CAPABILITIES = /** @type {const} */ ([
	['documentation', 'Adds documentation to the assets it discovers'],
	['statistics', 'Adds statistics to the assets it discovers'],
	['run_history', 'Adds run history to the assets it discovers'],
	['glossary', 'Creates glossary terms'],
	['zone_bindings', 'Tells Marmot which zone the hosts it connects to belong to'],
	['data_preview', 'Can show sample rows from the systems you connect it to'],
	['query', 'Can run queries against the systems you connect it to'],
	['tools', 'Adds tools that AI agents can call'],
	['triggers', 'Can start runs of its pipelines when something changes in the systems it watches'],
	['workload_identity', 'Signs in to the hosts it connects to as the Marmot pipeline that runs it']
]);

/**
 * @param {unknown} v
 * @returns {boolean}
 */
function isSet(v) {
	return v !== undefined && v !== null && v !== '' && v !== false;
}

/**
 * @param {NetworkPermission} n
 * @returns {string}
 */
function networkLine(n) {
	if (n.any_public_host === true) {
		return isSet(n.port) ? `Can connect to any host on the public internet, port ${n.port}` : 'Can connect to any host on the public internet';
	}
	if (isSet(n.host)) {
		const host = /** @type {string} */ (n.host);
		const port = isSet(n.port) ? `, port ${n.port}` : '';
		if (host.startsWith('*.')) return `Connects to any host under ${host.slice(2)}${port}`;
		return `Connects to ${host}${port}`;
	}
	const portFromConfig = isSet(n.port_from_config);
	const hasDefault = isSet(n.default_port);
	if (portFromConfig && hasDefault)
		return `Connects to the host and port you set in each pipeline, port ${n.default_port} if no port is set`;
	if (portFromConfig) return 'Connects to the host and port you set in each pipeline';
	if (isSet(n.port)) return `Connects to the host you set in each pipeline, port ${n.port}`;
	if (hasDefault)
		return `Connects to the host you set in each pipeline, port ${n.default_port} unless the host names one`;
	return 'Connects to the host you set in each pipeline';
}

/**
 * @param {string} url
 * @returns {string | null}
 */
function hostnameOf(url) {
	try {
		return new URL(url).hostname || null;
	} catch {
		return null;
	}
}

/**
 * @param {SignInPermission} s
 * @returns {string}
 */
function signInLine(s) {
	switch (s.type) {
		case 'oauth2':
			return `Signs in through ${(s.authorize_url && hostnameOf(s.authorize_url)) || s.type} when you connect a pipeline`;
		case 'github':
			return 'Signs in through GitHub, limited to the repositories you choose';
		case 'aws':
			return 'Signs in to AWS with the role or keys you set in each pipeline';
		case 'gcp':
			return 'Signs in to Google Cloud with the identity you set in each pipeline';
		case 'azure':
			return 'Signs in to Entra ID with the identity you set in each pipeline';
		default:
			return `Signs in with ${s.type}`;
	}
}

/**
 * One exact rule, as "key: value" pairs in the order they were declared.
 * @param {object} rule
 * @returns {string}
 */
function ruleText(rule) {
	return Object.entries(rule)
		.filter(([, v]) => v !== undefined && v !== null)
		.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(' ') : String(v)}`)
		.join(', ');
}

/**
 * The plain-language lines for a version's permissions and the exact rules behind them.
 * @param {CommunityPermissions | null | undefined} permissions
 * @returns {{ lines: string[]; rules: string[] }}
 */
export function describePermissions(permissions) {
	const p = permissions ?? {};
	const network = p.network ?? [];
	const files = p.files ?? [];
	const capabilities = p.capabilities ?? [];
	const signIn = p.sign_in ?? [];

	/** @type {string[]} */
	const lines = [];
	/** @type {string[]} */
	const rules = [];

	for (const n of network) {
		lines.push(networkLine(n));
		rules.push(`network: ${ruleText(n)}`);
	}
	for (const f of files) {
		lines.push(
			f.access === 'read_write'
				? 'Can change files at the path you set in each pipeline'
				: 'Can read files at the path you set in each pipeline'
		);
		rules.push(`files: ${ruleText(f)}`);
	}
	for (const [name, line] of CAPABILITIES) {
		if (capabilities.includes(name)) lines.push(line);
	}
	const known = new Set(CAPABILITIES.map(([name]) => /** @type {string} */ (name)));
	for (const c of capabilities) {
		if (!known.has(c)) lines.push(`Uses the ${c.replaceAll('_', ' ')} capability`);
	}
	for (const c of capabilities) rules.push(`capability: ${c}`);
	for (const s of signIn) {
		lines.push(signInLine(s));
		rules.push(`sign_in: ${ruleText(s)}`);
	}

	const unique = [...new Set(lines)];
	return { lines: unique.length > 0 ? unique : [NOTHING_DECLARED], rules };
}
