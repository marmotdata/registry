// The mark for every plugin and secret store. Keys are the `icon:` field in plugins.yaml and
// secret-stores.yaml, not the plugin name, so plugins can deliberately share a mark
// (glue/gluepipeline, kafka/kafkaconnect).
//
// Most marks come from @marmotdata/icons through <mm-provider-logo>, which bundles them offline and
// handles Light and Peat. A few are drawn here instead:
//   - local: the design system has no mark for the product, or only a generic glyph, and the
//     registry has the real artwork in static/img. Never borrow a neighbouring product's logo.
//   - provider: the plugin's icon key differs from the design system's provider key.
//
// hasDark swaps in static/img/dark-<name>.<ext> on Peat, for marks near-invisible on one ground.
//
// Any other key with no mark, which is most community plugins, gets the design system's neutral
// plugin glyph through <mm-icon>, so no card or page draws an empty square.

import { hasProviderMark, PROVIDER_ICON_FALLBACK } from '@marmotdata/icons';

export type IconSpec =
	| { provider: string }
	| { local: string; ext: 'svg' | 'png'; hasDark?: boolean }
	| { icon: string };

const LOCAL: Record<string, IconSpec> = {
	amundsen: { local: 'amundsen', ext: 'svg', hasDark: true },
	confluent: { local: 'confluent', ext: 'png' },
	dagster: { local: 'dagster', ext: 'png' },
	deltalake: { local: 'deltalake', ext: 'svg' },
	iceberg: { local: 'iceberg', ext: 'svg' },
	openmetadata: { local: 'openmetadata', ext: 'png' },
	pinot: { local: 'pinot', ext: 'svg' },
	questdb: { local: 'questdb', ext: 'svg' },
	redpanda: { local: 'redpanda', ext: 'svg' },
	spline: { local: 'spline', ext: 'png' },
	starrocks: { local: 'starrocks', ext: 'svg' },
	// Timescale rebranded to TigerData; the design system still carries the old clock mark.
	timescale: { local: 'timescale', ext: 'svg', hasDark: true },

	// Amazon Data Firehose has no mark; it shipped as Kinesis Data Firehose and sits in that family.
	firehose: { provider: 'kinesis' },
	azuredatafactory: { provider: 'azure-data-factory' },

	// Google and Microsoft products with no mark of their own take the vendor's mark.
	dataform: { provider: 'google' },
	dataplex: { provider: 'google' },
	googleanalytics: { provider: 'google' },
	googleworkspace: { provider: 'google' },
	spanner: { provider: 'google' },
	azuredevops: { provider: 'microsoft' },
	entraid: { provider: 'microsoft' },
	eventhubs: { provider: 'microsoft' },
	servicebus: { provider: 'microsoft' },

	// Secret stores. Vendor marks where the product has none of its own.
	'aws-secrets-manager': { local: 'aws-secrets-manager', ext: 'svg' },
	'azure-key-vault': { provider: 'azureblob' },
	'google-secret-manager': { provider: 'gcs' },
	vault: { local: 'vault', ext: 'svg' },

	// Other ways to populate Marmot, on the Usage tab.
	terraform: { local: 'terraform', ext: 'svg' },
	pulumi: { local: 'pulumi', ext: 'svg' }
};

export function iconSpec(name: string): IconSpec {
	const local = LOCAL[name];
	if (local) return local;
	return name && hasProviderMark(name) ? { provider: name } : { icon: PROVIDER_ICON_FALLBACK };
}
