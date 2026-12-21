export interface PluginVersion {
	version: string;
	digest: string;
	oci_ref: string;
	/** Semver constraint on the Marmot releases this version works with; null means every release. */
	marmot_version: string | null;
	yanked: boolean;
	yanked_reason: string | null;
	/** IDs of the plugin's advisories that apply to this version. */
	advisories: string[];
}

export interface PluginAdvisory {
	id: string;
	severity: 'low' | 'moderate' | 'high' | 'critical';
	affected: string;
	fixed: string;
	summary: string;
	url: string | null;
	published: string | null;
}

export interface Plugin {
	namespace: string;
	name: string;
	display_name: string;
	description: string;
	icon: string;
	category: string | null;
	status: string | null;
	features: string[];
	official: boolean;
	source: string | null;
	latest_version: string | null;
	versions: PluginVersion[];
	advisories: PluginAdvisory[];
}

export interface SecretStore {
	id: string;
	display_name: string;
	description: string;
	icon: string;
	status: string | null;
	federation: string | null;
}

export interface SecretStoreIndex {
	schema_version: number;
	secret_store_count: number;
	secret_stores: SecretStore[];
}

export interface PluginIndex {
	schema_version: number;
	plugin_count: number;
	plugins: Plugin[];
}

// Mirrors plugin-sdk types.
export type ConfigFieldType =
	| 'string'
	| 'int'
	| 'bool'
	| 'select'
	| 'multiselect'
	| 'password'
	| 'object';

export interface FieldOption {
	label: string;
	value: string;
}

export interface Validation {
	pattern?: string;
	min?: number;
	max?: number;
	min_len?: number;
	max_len?: number;
}

export interface ShowWhen {
	field: string;
	value: string;
}

export interface ConfigField {
	name: string;
	type: ConfigFieldType;
	label: string;
	description: string;
	required: boolean;
	default?: unknown;
	options?: FieldOption[];
	validation?: Validation;
	sensitive: boolean;
	placeholder?: string;
	fields?: ConfigField[];
	is_array?: boolean;
	show_when?: ShowWhen;
	hidden?: boolean;
}

export interface AssetSchemaField {
	name: string;
	type: string;
	description: string;
}

export interface AssetSchema {
	struct_name: string;
	display_name: string;
	description: string;
	fields: AssetSchemaField[];
}

export interface PluginMeta {
	id: string;
	name: string;
	description: string;
	icon: string;
	category: string;
	status: string;
	features?: string[];
	config_spec: ConfigField[];
	asset_schemas?: AssetSchema[];
}

// Community plugins, written to static/community.json and static/status/ by the build scripts.

export type CheckResult = 'pass' | 'fail' | 'skipped';

export interface CommunityChecks {
	manifest: CheckResult;
	signature: CheckResult;
	permissions: CheckResult;
}

export interface NetworkPermission {
	host?: string;
	port?: number;
	from_config?: string;
	port_from_config?: string | boolean;
	default_port?: number;
	any_public_host?: boolean;
}

export interface FilePermission {
	from_config: string;
	access: 'read' | 'read_write' | string;
}

export interface SignInPermission {
	type: 'oauth2' | 'github' | 'aws' | string;
	authorize_url?: string;
	token_url?: string;
	scopes?: string[];
	token_field?: string;
	[key: string]: unknown;
}

export interface CommunityPermissions {
	network?: NetworkPermission[];
	files?: FilePermission[];
	capabilities?: string[];
	sign_in?: SignInPermission[];
}

export interface CommunityVersion {
	version: string;
	digest: string;
	released: string | null;
	/** Semver constraint on the Marmot releases this version works with; null means every release. */
	marmot_version: string | null;
	permissions: CommunityPermissions;
	checks: CommunityChecks;
}

export interface StatusMessage {
	code: string;
	message: string;
	fix?: string | null;
	check?: string;
}

/** A listed community plugin as community.json gives it; the plugin's own entry has the rest. */
export interface CommunitySummary {
	namespace: string;
	name: string;
	display_name: string;
	description: string;
	category: string | null;
	icon: string | null;
	tier: 'community';
	repository: {
		url: string;
		full_name: string;
		id: number;
		owner_id: number;
		stars: number | null;
	};
	oci: string;
	identity: { issuer: string; signer_workflow: string; source_repository: string };
	/** Oldest first. */
	versions: Pick<CommunityVersion, 'version' | 'digest' | 'released' | 'marmot_version'>[];
	latest_version: string;
	rank: number;
	/** A bucket such as "10+" or "1k+"; null until install counts exist. */
	installs: string | null;
	first_listed: string | null;
	status: { state: 'listed'; problems: string[]; new_publisher: boolean };
}

export interface CommunityPlugin {
	namespace: string;
	name: string;
	display_name: string;
	description: string;
	category: string | null;
	icon: string;
	tier: 'community';
	repository: {
		url: string;
		full_name: string;
		id: number;
		owner_id: number;
		stars: number | null;
	};
	publisher: { login: string; url: string };
	oci: string;
	identity: { issuer: string; signer_workflow: string; source_repository: string };
	/** Oldest first. */
	versions: CommunityVersion[];
	latest_version: string;
	rank: number;
	/** A bucket such as "10+" or "1k+"; null until install counts exist. */
	installs: string | null;
	first_listed: string | null;
	status: {
		state: 'listed';
		problems: StatusMessage[];
		warnings: StatusMessage[];
		new_publisher: boolean;
	};
}

export type PluginState = 'listed' | 'failing' | 'delisted' | 'pending';

export interface PluginStatusRelease {
	version: string;
	digest: string;
	/** When the registry first checked it; absent from status files written before it was added. */
	released?: string | null;
	/** os/architecture, such as linux/arm64. */
	platforms?: string[];
	state: 'listed' | 'failing' | 'yanked' | 'pending';
	checks: CommunityChecks;
	problems: StatusMessage[];
	warnings: StatusMessage[];
}

export interface PluginStatus {
	id: string;
	state: PluginState;
	checked: string | null;
	repository: string;
	new_publisher: boolean;
	reason: string | null;
	/** Newest first. */
	releases: PluginStatusRelease[];
}
