// Resolves a tag in an OCI registry to its digest, anonymously, the way an unauthenticated
// Marmot pulls: GHCR and most registries answer with a bearer challenge whose token is free for
// public images.

const INDEX = 'application/vnd.oci.image.index.v1+json';

function parseChallenge(header) {
	const m = /^Bearer\s+(.*)$/i.exec(header ?? '');
	if (!m) return null;
	const params = {};
	for (const part of m[1].matchAll(/(\w+)="([^"]*)"/g)) params[part[1]] = part[2];
	return params.realm ? params : null;
}

/** Returns the digest ref names in the image repository oci ("host/path"), or null when there is none. */
export async function resolveDigest(client, oci, ref) {
	const slash = oci.indexOf('/');
	const host = oci.slice(0, slash);
	const path = oci.slice(slash + 1);
	const url = `https://${host}/v2/${path}/manifests/${encodeURIComponent(ref)}`;
	let res = await client.request(url, { method: 'HEAD', headers: { accept: INDEX } });
	if (res.status === 401) {
		const challenge = parseChallenge(res.headers.get('www-authenticate'));
		if (!challenge) return null;
		const realm = new URL(challenge.realm);
		// The token endpoint must belong to the registry, so a hostile registry cannot send the crawler elsewhere.
		if (realm.protocol !== 'https:' || !(realm.hostname === host.split(':')[0] || realm.hostname.endsWith('.' + host.split(':')[0]))) return null;
		if (challenge.service) realm.searchParams.set('service', challenge.service);
		realm.searchParams.set('scope', challenge.scope ?? `repository:${path}:pull`);
		const tokenRes = await client.request(realm.toString());
		if (!tokenRes.ok) return null;
		const { token, access_token } = await tokenRes.json();
		res = await client.request(url, { method: 'HEAD', headers: { accept: INDEX, authorization: `Bearer ${token ?? access_token}` } });
	}
	if (res.status === 404 || res.status === 401 || res.status === 403) return null;
	if (!res.ok) throw new Error(`${oci}:${ref}: ${res.status}`);
	const digest = res.headers.get('docker-content-digest');
	return /^sha256:[a-f0-9]{64}$/.test(digest ?? '') ? digest : null;
}
