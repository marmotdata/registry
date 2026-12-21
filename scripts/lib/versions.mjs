// Format-preserving edits to plugins.yaml for sync-plugin-versions (no YAML round-trip).

// insertVersion appends a version after the plugin's last version entry, including any fields
// that entry carries beyond its digest. A plugin with no versions yet gets a versions block after
// its last field, so a new entry needs only its descriptive fields before the first sync.
export function insertVersion(source, plugin, version, digest, annotations) {
	const header = `  - namespace: ${plugin.namespace}\n    name: ${plugin.name}\n`;
	const start = source.indexOf(header);
	if (start === -1) throw new Error('plugin block not found in yaml');
	const nextStart = source.indexOf('\n  - namespace:', start + header.length);
	const blockEnd = nextStart === -1 ? source.length : nextStart + 1;
	const block = source.slice(start, blockEnd);

	let insertion = `      - version: ${version}\n        digest: ${digest}\n`;
	const marmotVersion = annotations['io.marmotdata.plugin.marmot-version'];
	if (marmotVersion) insertion += `        marmot_version: "${marmotVersion}"\n`;
	const protocol = Number(annotations['io.marmotdata.plugin.protocol-version']);
	if (protocol && protocol !== 1) insertion += `        protocol_version: ${protocol}\n`;
	const created = annotations['org.opencontainers.image.created'];
	if (created) insertion += `        released: ${created}\n`;

	const versionRe = /^ {6}- version: .*\n(?: {8}.*\n)*/gm;
	const matches = [...block.matchAll(versionRe)];
	if (matches.length > 0) {
		const last = matches[matches.length - 1];
		const insertAt = start + last.index + last[0].length;
		return source.slice(0, insertAt) + insertion + source.slice(insertAt);
	}

	if (/^ {4}versions:/m.test(block)) throw new Error('versions key present but no entry to anchor insertion');
	const insertAt = start + block.replace(/\n+$/, '').length;
	return source.slice(0, insertAt) + `\n    versions:\n` + insertion.slice(0, -1) + source.slice(insertAt);
}
