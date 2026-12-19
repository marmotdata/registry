// Table test for describePermissions. Run with: node --test src/lib/permissions.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describePermissions, NOTHING_DECLARED } from './permissions.js';

/** @type {Array<[string, import('./types').CommunityPermissions | null | undefined, string[]]>} */
const cases = [
	['nothing declared', {}, [NOTHING_DECLARED]],
	['null permissions', null, [NOTHING_DECLARED]],
	[
		'wildcard host',
		{ network: [{ host: '*.snowflakecomputing.com', port: 443 }] },
		['Connects to any host under snowflakecomputing.com, port 443']
	],
	[
		'any public host on one port',
		{ network: [{ any_public_host: true, port: 443 }] },
		['Can connect to any host on the public internet, port 443']
	],
	['any public host on any port', { network: [{ any_public_host: true }] }, ['Can connect to any host on the public internet']],
	['exact host', { network: [{ host: 'api.example.com', port: 8443 }] }, ['Connects to api.example.com, port 8443']],
	[
		'host from config with a fixed port',
		{ network: [{ from_config: 'host', port: 5432 }] },
		['Connects to the host you set in each pipeline, port 5432']
	],
	[
		'host and port from config with a default port',
		{ network: [{ from_config: 'host', port_from_config: 'port', default_port: 5432 }] },
		['Connects to the host and port you set in each pipeline, port 5432 if no port is set']
	],
	[
		'host and port from config',
		{ network: [{ from_config: 'host', port_from_config: 'port' }] },
		['Connects to the host and port you set in each pipeline']
	],
	[
		'host from config with a default port',
		{ network: [{ from_config: 'url', default_port: 443 }] },
		['Connects to the host you set in each pipeline, port 443 unless the host names one']
	],
	['host from config alone', { network: [{ from_config: 'url' }] }, ['Connects to the host you set in each pipeline']],
	[
		'files',
		{
			files: [
				{ from_config: 'path', access: 'read' },
				{ from_config: 'out', access: 'read_write' }
			]
		},
		['Can read files at the path you set in each pipeline', 'Can change files at the path you set in each pipeline']
	],
	[
		'capabilities in the console order, unknown ones last',
		{
			capabilities: [
				'workload_identity',
				'custom_thing',
				'triggers',
				'tools',
				'query',
				'data_preview',
				'zone_bindings',
				'glossary',
				'run_history',
				'statistics',
				'documentation'
			]
		},
		[
			'Adds documentation to the assets it discovers',
			'Adds statistics to the assets it discovers',
			'Adds run history to the assets it discovers',
			'Creates glossary terms',
			'Tells Marmot which zone the hosts it connects to belong to',
			'Can show sample rows from the systems you connect it to',
			'Can run queries against the systems you connect it to',
			'Adds tools that AI agents can call',
			'Can start runs of its pipelines when something changes in the systems it watches',
			'Signs in to the hosts it connects to as the Marmot pipeline that runs it',
			'Uses the custom thing capability'
		]
	],
	[
		'oauth2 sign-in names the authorize host',
		{ sign_in: [{ type: 'oauth2', authorize_url: 'https://auth.example.com/authorize' }] },
		['Signs in through auth.example.com when you connect a pipeline']
	],
	[
		'oauth2 sign-in without a usable URL falls back to the type',
		{ sign_in: [{ type: 'oauth2', authorize_url: 'not a url' }] },
		['Signs in through oauth2 when you connect a pipeline']
	],
	['github sign-in', { sign_in: [{ type: 'github' }] }, ['Signs in through GitHub, limited to the repositories you choose']],
	['aws sign-in', { sign_in: [{ type: 'aws' }] }, ['Signs in to AWS with the role or keys you set in each pipeline']],
	['gcp sign-in', { sign_in: [{ type: 'gcp' }] }, ['Signs in to Google Cloud with the identity you set in each pipeline']],
	['azure sign-in', { sign_in: [{ type: 'azure' }] }, ['Signs in to Entra ID with the identity you set in each pipeline']],
	['other sign-in', { sign_in: [{ type: 'saml' }] }, ['Signs in with saml']],
	[
		'everything, in order',
		{
			network: [{ from_config: 'url', default_port: 443 }, { host: '*.snowflakecomputing.com', port: 443 }],
			files: [{ from_config: 'path', access: 'read' }],
			capabilities: ['query', 'documentation'],
			sign_in: [{ type: 'github' }]
		},
		[
			'Connects to the host you set in each pipeline, port 443 unless the host names one',
			'Connects to any host under snowflakecomputing.com, port 443',
			'Can read files at the path you set in each pipeline',
			'Adds documentation to the assets it discovers',
			'Can run queries against the systems you connect it to',
			'Signs in through GitHub, limited to the repositories you choose'
		]
	]
];

for (const [name, permissions, want] of cases) {
	test(name, () => {
		assert.deepEqual(describePermissions(permissions).lines, want);
	});
}

test('rules list each declaration exactly', () => {
	const { rules } = describePermissions({
		network: [{ host: '*.snowflakecomputing.com', port: 443 }],
		files: [{ from_config: 'path', access: 'read' }],
		capabilities: ['query'],
		sign_in: [{ type: 'oauth2', authorize_url: 'https://auth.example.com/authorize', scopes: ['read', 'write'] }]
	});
	assert.deepEqual(rules, [
		'network: host: *.snowflakecomputing.com, port: 443',
		'files: from_config: path, access: read',
		'capability: query',
		'sign_in: type: oauth2, authorize_url: https://auth.example.com/authorize, scopes: read write'
	]);
});

test('an any_public_host rule is listed exactly', () => {
	const { rules } = describePermissions({ network: [{ any_public_host: true, port: 443 }, { any_public_host: true }] });
	assert.deepEqual(rules, ['network: any_public_host: true, port: 443', 'network: any_public_host: true']);
});

test('nothing declared has no rules', () => {
	assert.deepEqual(describePermissions({}).rules, []);
});
