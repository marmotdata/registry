<script lang="ts">
	import { base } from '$app/paths';
	import { SITE_URL } from '$lib/site';
	import PluginIcon from '$lib/components/PluginIcon.svelte';
	import { categoryOf } from '$lib/taxonomy';
	import Tabs from '$lib/components/Tabs.svelte';
	import { onMount } from 'svelte';
	import { describePermissions, NOTHING_DECLARED, SANDBOX_LINE } from '$lib/permissions.js';
	import { COMMUNITY_NOTICE, communityIcon, formatDate, installsValue, reportUrl, shortDigest, statusPath } from '$lib/community';
	import type { CheckResult, PluginStatusRelease, StatusMessage } from '$lib/types';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let plugin = $derived(data.plugin);
	let docsHtml = $derived(data.docsHtml);
	let pluginId = $derived(`${plugin.namespace}/${plugin.name}`);
	let category = $derived(categoryOf(plugin));
	let latest = $derived(
		plugin.versions.find((v) => v.version === plugin.latest_version) ?? plugin.versions.at(-1)
	);
	let permissions = $derived(describePermissions(latest?.permissions));
	let warnings = $derived(plugin.status?.warnings ?? []);
	let installCmd = $derived(`marmot plugins install ${pluginId}`);
	let pipelineYaml = $derived(
		`name: my-${plugin.name}-pipeline\nruns:\n  - ${pluginId}:\n      # The plugin's settings go here; its README lists them.`
	);
	let permissionCount = $derived(permissions.lines[0] === NOTHING_DECLARED ? 0 : permissions.lines.length);

	/** Every release the registry checked, newest first: from the status file, or the listed versions when it could not be read. */
	let releases = $derived<PluginStatusRelease[]>(
		data.status?.releases ??
			plugin.versions
				.slice()
				.reverse()
				.map((v) => ({ version: v.version, digest: v.digest, released: v.released, state: 'listed' as const, checks: v.checks, problems: [], warnings: [] }))
	);

	type TabId = 'overview' | 'usage' | 'permissions' | 'versions';
	let tabs = $derived(
		[
			{ id: 'overview' as TabId, label: 'Overview', icon: 'menu-book', count: null, show: !!docsHtml },
			{ id: 'usage' as TabId, label: 'Usage', icon: 'terminal', count: null, show: true },
			{ id: 'permissions' as TabId, label: 'Permissions', icon: 'shield', count: permissionCount, show: true },
			{ id: 'versions' as TabId, label: 'Versions', icon: 'history', count: releases.length, show: true }
		].filter((t) => t.show)
	);
	// svelte-ignore state_referenced_locally
	let activeTab = $state<TabId>(data.docsHtml ? 'overview' : 'usage');

	onMount(() => {
		const hash = window.location.hash.slice(1) as TabId;
		if (tabs.some((t) => t.id === hash)) activeTab = hash;
	});

	function setTab(id: TabId) {
		activeTab = id;
		window.history.replaceState(window.history.state, '', `#${id}`);
	}

	const STATES: Record<PluginStatusRelease['state'], { label: string; tone: string; icon: string }> = {
		listed: { label: 'Listed', tone: 'success', icon: 'check-circle' },
		yanked: { label: 'Yanked', tone: 'warning', icon: 'block' },
		failing: { label: 'Failing', tone: 'danger', icon: 'error' },
		pending: { label: 'Pending', tone: 'info', icon: 'schedule' }
	};

	const CHECK_WORDS: Record<string, string> = { pass: 'passed', fail: 'failed', skipped: 'skipped', pending: 'pending' };

	function checkLine(name: string, result: CheckResult | string | undefined): string {
		return `${name} ${CHECK_WORDS[result ?? ''] ?? 'not run'}`;
	}
	let publisherUrl = $derived(httpUrl(plugin.publisher?.url));
	let repositoryUrl = $derived(httpUrl(plugin.repository?.url));
	let workflowUrl = $derived(
		plugin.identity?.source_repository && plugin.identity.signer_workflow
			? `https://github.com/${plugin.identity.source_repository}/blob/HEAD/${plugin.identity.signer_workflow}`
			: null
	);

	/** Only http(s) links from the generated data reach an href. */
	function httpUrl(url: string | null | undefined): string | null {
		if (!url) return null;
		try {
			const u = new URL(url);
			return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
		} catch {
			return null;
		}
	}

	const WARNING_HEADINGS: Record<string, string> = {
		'name-lookalike': 'Its name is close to another plugin',
		'name-reserved': 'Its name uses a reserved word',
		'platform-missing': 'It is not built for every platform'
	};

	const INGEST_CMD = 'marmot ingest -c ingest.yaml';

	function warningHeading(w: StatusMessage): string {
		return WARNING_HEADINGS[w.code] ?? 'Check this before you install it';
	}
</script>

<svelte:head>
	<title>{plugin.display_name} · Community plugin · Marmot Plugin Registry</title>
	<meta name="description" content={plugin.description} />
	<meta property="og:title" content="{plugin.display_name} · Marmot Plugin Registry" />
	<meta property="og:description" content={plugin.description} />
	<meta property="og:url" content="{SITE_URL}/community/{plugin.namespace}/{plugin.name}" />
</svelte:head>

<!-- Header ----------------------------------------------------------------- -->
<mm-page-header heading={plugin.display_name}>
	<div slot="description" class="intro">
		<p class="id">
			<span class="mm-mono">{pluginId}</span>
			<mm-copy-button value={pluginId} label="Copy plugin ID" icon-only size="sm"></mm-copy-button>
		</p>
		<p class="description">{plugin.description}</p>
	</div>
	<mm-breadcrumbs slot="breadcrumbs">
		<mm-breadcrumb href="{base}/">Registry</mm-breadcrumb>
		<mm-breadcrumb href="{base}/?tier=community">Community</mm-breadcrumb>
		<mm-breadcrumb>{plugin.display_name}</mm-breadcrumb>
	</mm-breadcrumbs>
	<span slot="leading" class="leading"><PluginIcon iconName={communityIcon(plugin)} size={40} /></span>
	<span slot="tags" class="tags">
		<span class="mm-tag"><mm-icon name="groups" size={14}></mm-icon>Community</span>
		{#if plugin.status?.new_publisher}
			<mm-status-pill status="info" icon="person">New publisher</mm-status-pill>
		{/if}
		{#if category}<span class="mm-tag"><mm-icon name={category.icon} size={14}></mm-icon>{category.label}</span>{/if}
		{#if latest?.marmot_version}
			<span class="mm-tag" title="The Marmot releases this version works with"
				><mm-icon name="extension" size={14}></mm-icon>Marmot {latest.marmot_version}</span
			>
		{/if}
	</span>
	{#if repositoryUrl}
		<mm-button slot="actions" href={repositoryUrl} target="_blank">
			<mm-provider-logo slot="icon" provider="github" size={16} decorative></mm-provider-logo>
			Source<span class="mm-visually-hidden"> (opens in a new tab)</span>
		</mm-button>
	{/if}
</mm-page-header>

<mm-callout class="notice" tone="warning" data-testid="community-notice">{COMMUNITY_NOTICE}</mm-callout>

{#each warnings as w (w.code + w.message)}
	<mm-callout class="notice" tone="warning" heading={warningHeading(w)}>{w.message}</mm-callout>
{/each}

<div class="layout">
	<div class="main">
		<Tabs {tabs} active={activeTab} label="Plugin sections" onselect={setTab} />

		<!-- Overview ---------------------------------------------------------- -->
		{#if docsHtml}
			<div role="tabpanel" id="tabpanel-overview" aria-labelledby="tab-overview" hidden={activeTab !== 'overview'} class="mm-prose">
				{@html docsHtml}
			</div>
		{/if}

		<!-- Usage ------------------------------------------------------------- -->
		<div role="tabpanel" id="tabpanel-usage" aria-labelledby="tab-usage" hidden={activeTab !== 'usage'} class="panel">
			<section aria-labelledby="install-heading" class="section">
				<h2 id="install-heading" class="mm-heading">Install</h2>
				<p class="mm-caption">Run this where Marmot runs. It shows what the plugin asks for, then approves this version.</p>
				<mm-code-sample language="shell" code={installCmd}></mm-code-sample>
			</section>
			<section aria-labelledby="pipeline-heading" class="section">
				<h2 id="pipeline-heading" class="mm-heading">Add it to a pipeline</h2>
				<p class="mm-caption">
					In the UI, create a pipeline and pick <span class="mm-mono">{pluginId}</span>. With the CLI, save a config like this and
					run <code>marmot ingest</code>.
				</p>
				<mm-code-sample filename="ingest.yaml" language="yaml" code={pipelineYaml}></mm-code-sample>
				<mm-code-sample language="shell" code={INGEST_CMD}></mm-code-sample>
				<mm-link href="https://marmotdata.io/docs/Configure/install-community-plugins" external
					>Read how to install community plugins</mm-link
				>
			</section>
		</div>

		<!-- Permissions ------------------------------------------------------- -->
		<div role="tabpanel" id="tabpanel-permissions" aria-labelledby="tab-permissions" hidden={activeTab !== 'permissions'} class="panel">
			<section aria-labelledby="perms-heading" class="section">
				<h2 id="perms-heading" class="mm-heading">What it can do</h2>
				{#if latest}<p class="mm-caption">Declared by version {latest.version}.</p>{/if}
				<ul class="perms">
					{#each permissions.lines as line (line)}
						<li>{line}</li>
					{/each}
				</ul>
				<p class="sandbox">{SANDBOX_LINE}</p>
				{#if permissions.rules.length > 0}
					<mm-disclosure summary="Show the exact rules">
						<ul class="rules">
							{#each permissions.rules as rule, i (i)}
								<li><code class="mm-mono">{rule}</code></li>
							{/each}
						</ul>
					</mm-disclosure>
				{/if}
			</section>
		</div>

		<!-- Versions ---------------------------------------------------------- -->
		<div role="tabpanel" id="tabpanel-versions" aria-labelledby="tab-versions" hidden={activeTab !== 'versions'} class="panel">
			<section aria-labelledby="versions-heading" class="section">
				<h2 id="versions-heading" class="mm-heading">Versions</h2>
				<p class="mm-caption">Every release the registry checked. Marmot installs only listed versions.</p>
				<div class="mm-table-wrap">
					<table class="mm-table">
						<thead>
							<tr>
								<th scope="col">Version</th>
								<th scope="col">State</th>
								<th scope="col">Released</th>
								<th scope="col">Platforms</th>
								<th scope="col">Checks</th>
								<th scope="col">Digest</th>
							</tr>
						</thead>
						<tbody>
							{#each releases as r (r.version)}
								{@const state = STATES[r.state] ?? STATES.pending}
								<tr>
									<td class="mm-num">
										{r.version}{#if r.version === latest?.version}<span class="mm-caption latest">Latest</span>{/if}
									</td>
									<td><mm-status-pill status={state.tone} icon={state.icon}>{state.label}</mm-status-pill></td>
									<td>{formatDate(r.released)}</td>
									<td>{r.platforms?.length ? r.platforms.join(', ') : 'Unknown'}</td>
									<td class="checks">
										<span>{checkLine('Manifest', r.checks?.manifest)}</span>
										<span>{checkLine('Signature', r.checks?.signature)}</span>
										<span>{checkLine('Permissions', r.checks?.permissions)}</span>
									</td>
									<td><span class="mm-mono" title={r.digest ?? ''}>{r.digest ? shortDigest(r.digest) : 'None'}</span></td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<mm-link href="{base}{statusPath(pluginId)}">See each release's problems on the status page</mm-link>
			</section>
		</div>
	</div>

	<!-- Sidebar ------------------------------------------------------------- -->
	<aside class="side" aria-label="Publisher and trust">
		<section class="mm-panel" aria-labelledby="publisher-heading">
			<div class="mm-panel__head">
				<h2 id="publisher-heading" class="mm-panel__title">Publisher</h2>
			</div>
			<div class="mm-panel__body publisher">
				<p>
					Published by
					{#if publisherUrl}
						<mm-link href={publisherUrl} external>{plugin.publisher.login}</mm-link>
					{:else}
						<strong>{plugin.publisher?.login}</strong>
					{/if}
					on GitHub
				</p>
				{#if plugin.status?.new_publisher}
					<p class="mm-caption">New publisher: this is their first plugin in the registry.</p>
				{/if}
				<mm-description-list layout="stacked">
					{#if repositoryUrl}
						<mm-description term="Repository">
							<mm-link href={repositoryUrl} external>{plugin.repository.full_name}</mm-link>
						</mm-description>
					{/if}
					{#if plugin.identity?.signer_workflow}
						<mm-description term="Signed by workflow" mono>
							{#if workflowUrl}
								<mm-link href={workflowUrl} external>{plugin.identity.signer_workflow}</mm-link>
							{:else}
								{plugin.identity.signer_workflow}
							{/if}
						</mm-description>
					{/if}
					{#if latest}
						<mm-description term="Version {latest.version}">
							{#if latest.checks?.signature === 'pass'}
								<mm-status-pill status="success" icon="verified">Signature verified</mm-status-pill>
							{:else}
								<mm-status-pill status="warning" icon="warning">Signature not verified</mm-status-pill>
							{/if}
						</mm-description>
					{/if}
				</mm-description-list>
			</div>
		</section>

		<section class="mm-panel" aria-labelledby="about-heading">
			<div class="mm-panel__head">
				<h2 id="about-heading" class="mm-panel__title">About</h2>
			</div>
			<div class="mm-panel__body">
				<mm-description-list>
					<mm-description term="Maintainer">Community</mm-description>
					<mm-description term="Installs">{installsValue(plugin.installs)}</mm-description>
					{#if category}
						<mm-description term="Category">
							<mm-link quiet href="{base}/?category={category.id}">{category.label}</mm-link>
						</mm-description>
					{/if}
					{#if plugin.first_listed}
						<mm-description term="Listed since">{formatDate(plugin.first_listed)}</mm-description>
					{/if}
				</mm-description-list>
			</div>
		</section>

		<section class="mm-panel" aria-labelledby="checks-heading">
			<div class="mm-panel__head">
				<h2 id="checks-heading" class="mm-panel__title">Registry checks</h2>
			</div>
			<div class="mm-panel__body links">
				<mm-link href="{base}{statusPath(pluginId)}">See the check results for every release</mm-link>
				<mm-link href={reportUrl(pluginId)} external>Report this plugin</mm-link>
			</div>
		</section>
	</aside>
</div>

<style>
	.leading {
		display: inline-grid;
		place-items: center;
		inline-size: 56px;
		block-size: 56px;
		background: var(--mm-surface);
		border: 1px solid var(--mm-rule);
		border-radius: var(--radius-md);
	}
	.intro {
		display: grid;
		gap: var(--space-2);
	}
	.intro p {
		margin: 0;
	}
	.id {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		color: var(--mm-text-2);
	}
	.description,
	.tags {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}
	.notice {
		display: block;
		margin-block-start: var(--space-6);
	}
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 20rem;
		gap: var(--space-8);
		align-items: start;
		margin-block-start: var(--space-8);
	}
	.main {
		min-inline-size: 0;
	}
	.panel {
		display: grid;
		gap: var(--space-8);
	}
	.checks {
		display: grid;
		gap: 2px;
		font: var(--text-dense);
		white-space: nowrap;
	}
	.section {
		display: grid;
		gap: var(--space-3);
	}
	.section h2,
	.section > p {
		margin: 0;
	}
	.perms {
		margin: 0;
		padding-inline-start: var(--space-5);
		font: var(--text-body);
	}
	.perms li + li {
		margin-block-start: var(--space-1);
	}
	.sandbox {
		max-inline-size: 72ch;
		color: var(--mm-text-2);
	}
	.rules {
		margin: 0;
		padding-inline-start: var(--space-5);
		font: var(--text-dense);
	}
	.rules code {
		overflow-wrap: anywhere;
	}
	.latest {
		margin-inline-start: var(--space-2);
	}
	.mm-prose {
		max-inline-size: 80ch;
	}
	.side {
		position: sticky;
		inset-block-start: calc(var(--mm-control) + var(--space-8));
		display: grid;
		gap: var(--space-4);
	}
	.publisher {
		display: grid;
		gap: var(--space-3);
	}
	.publisher p {
		margin: 0;
	}
	.links {
		display: grid;
		gap: var(--space-2);
		justify-items: start;
	}
	@media (max-width: 1100px) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
		.side {
			position: static;
		}
	}
</style>
