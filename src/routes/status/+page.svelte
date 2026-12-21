<script lang="ts">
	import { onMount } from 'svelte';
	import { asset, base } from '$app/paths';
	import { PLUGIN_ID, communityPath, formatDate, reportUrl, shortDigest } from '$lib/community';
	import type { CheckResult, PluginState, PluginStatus, PluginStatusRelease, StatusMessage } from '$lib/types';

	type View =
		| { kind: 'loading' }
		| { kind: 'invalid' }
		| { kind: 'missing'; id: string }
		| { kind: 'ready'; id: string; status: PluginStatus };

	let view = $state<View>({ kind: 'loading' });

	onMount(async () => {
		const id = new URLSearchParams(window.location.search).get('plugin') ?? '';
		if (!PLUGIN_ID.test(id)) {
			view = { kind: 'invalid' };
			return;
		}
		try {
			const res = await fetch(asset(`/status/${id}.json`));
			if (!res.ok) {
				view = { kind: 'missing', id };
				return;
			}
			view = { kind: 'ready', id, status: (await res.json()) as PluginStatus };
		} catch {
			view = { kind: 'missing', id };
		}
	});

	type Tone = 'success' | 'warning' | 'info' | 'danger' | 'neutral';

	const PLUGIN_STATES: Record<PluginState, { label: string; tone: Tone; text: string }> = {
		listed: { label: 'Listed', tone: 'success', text: 'At least one release passed every check and is listed.' },
		failing: { label: 'Failing', tone: 'danger', text: 'No release has passed every check yet, so it is not listed.' },
		delisted: { label: 'Delisted', tone: 'danger', text: 'The registry has removed it from the listing.' },
		pending: { label: 'Pending', tone: 'info', text: 'The registry has not checked it yet.' }
	};

	const RELEASE_STATES: Record<PluginStatusRelease['state'], { label: string; tone: Tone }> = {
		listed: { label: 'Listed', tone: 'success' },
		failing: { label: 'Failing', tone: 'danger' },
		yanked: { label: 'Yanked', tone: 'warning' },
		pending: { label: 'Pending', tone: 'info' }
	};

	const CHECKS: { key: keyof PluginStatusRelease['checks']; label: string }[] = [
		{ key: 'manifest', label: 'Manifest' },
		{ key: 'signature', label: 'Signature' },
		{ key: 'permissions', label: 'Permissions' }
	];

	const RESULTS: Record<CheckResult, { label: string; tone: Tone; icon: string }> = {
		pass: { label: 'Passed', tone: 'success', icon: 'check-circle' },
		fail: { label: 'Failed', tone: 'danger', icon: 'cancel' },
		skipped: { label: 'Skipped', tone: 'neutral', icon: 'block' }
	};

	function pluginState(s: string) {
		return PLUGIN_STATES[s as PluginState] ?? { label: s, tone: 'neutral' as Tone, text: '' };
	}
	function releaseState(s: string) {
		return RELEASE_STATES[s as PluginStatusRelease['state']] ?? { label: s, tone: 'neutral' as Tone };
	}
	function result(r: string | undefined) {
		return RESULTS[r as CheckResult] ?? { label: r ?? 'Unknown', tone: 'neutral' as Tone, icon: 'help' };
	}
	function messageText(m: StatusMessage): string {
		return [m.message, m.fix].filter(Boolean).join(' ');
	}
	function httpUrl(url: string | null | undefined): string | null {
		if (!url) return null;
		try {
			const u = new URL(url);
			return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
		} catch {
			return null;
		}
	}
</script>

<svelte:head>
	<title>{view.kind === 'ready' ? `${view.id} status` : 'Plugin status'} · Marmot Plugin Registry</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#if view.kind === 'loading'}
	<p class="mm-caption" aria-live="polite">Loading status…</p>
{:else if view.kind === 'invalid'}
	<mm-empty-state
		heading="No plugin given"
		description="Open this page with a plugin, for example ?plugin=owner/name, using lower-case letters, digits and hyphens."
	>
		<mm-button slot="action" variant="primary" href="{base}/">Browse plugins</mm-button>
	</mm-empty-state>
{:else if view.kind === 'missing'}
	<mm-empty-state
		heading="No status for {view.id}"
		description="The registry has not crawled a community plugin with this name. Check the spelling, or wait for the next crawl if it was added recently."
	>
		<mm-button slot="action" variant="primary" href="{base}/">Browse plugins</mm-button>
	</mm-empty-state>
{:else}
	{@const s = view.status}
	{@const st = pluginState(s.state)}
	{@const repo = httpUrl(s.repository)}
	<mm-page-header heading="{view.id} status">
		<div slot="description" class="intro">
			<p>{st.text}</p>
			{#if s.checked}<p class="mm-caption">Last checked {formatDate(s.checked)}.</p>{/if}
		</div>
		<mm-breadcrumbs slot="breadcrumbs">
			<mm-breadcrumb href="{base}/">Registry</mm-breadcrumb>
			<mm-breadcrumb>Status</mm-breadcrumb>
		</mm-breadcrumbs>
		<span slot="tags" class="tags">
			<mm-status-pill status={st.tone}>{st.label}</mm-status-pill>
			{#if s.new_publisher}<mm-status-pill status="info" icon="person">New publisher</mm-status-pill>{/if}
		</span>
		{#if s.state === 'listed'}
			<mm-button slot="actions" href="{base}{communityPath({ namespace: view.id.split('/')[0], name: view.id.split('/')[1] })}"
				>View plugin</mm-button
			>
		{/if}
		{#if repo}
			<mm-button slot="actions" href={repo} target="_blank">
				<mm-provider-logo slot="icon" provider="github" size={16} decorative></mm-provider-logo>
				Source<span class="mm-visually-hidden"> (opens in a new tab)</span>
			</mm-button>
		{/if}
	</mm-page-header>

	{#if s.state === 'delisted'}
		<mm-callout class="notice" tone="danger" heading="Delisted">
			{s.reason ?? 'No reason was recorded.'}
		</mm-callout>
	{/if}

	<section class="releases" aria-labelledby="releases-heading">
		<h2 id="releases-heading" class="mm-heading">Releases</h2>
		{#if s.releases.length === 0}
			<p class="mm-caption">No releases have been checked yet.</p>
		{/if}
		{#each s.releases as r (r.version + r.digest)}
			{@const rs = releaseState(r.state)}
			<section class="mm-panel release" aria-labelledby="release-{r.version}">
				<div class="mm-panel__head">
					<h3 id="release-{r.version}" class="mm-panel__title">Version {r.version}</h3>
					<mm-status-pill status={rs.tone}>{rs.label}</mm-status-pill>
				</div>
				<div class="mm-panel__body body">
					<p class="mm-caption"><span class="mm-mono" title={r.digest}>{shortDigest(r.digest)}</span></p>
					<ul class="checks" aria-label="Checks">
						{#each CHECKS as c (c.key)}
							{@const res = result(r.checks?.[c.key])}
							<li>
								<span class="check-label">{c.label}</span>
								<mm-status-pill status={res.tone} icon={res.icon}>{res.label}</mm-status-pill>
							</li>
						{/each}
					</ul>
					{#if r.problems?.length}
						<div>
							<h4 class="mm-heading-sm">Problems</h4>
							<ul class="messages">
								{#each r.problems as p, i (i)}
									<li><code class="mm-mono">{p.code}</code>: {messageText(p)}</li>
								{/each}
							</ul>
							<mm-link href="https://marmotdata.io/docs/Develop/plugin-manifest-reference#check-codes" external
								>What each code means</mm-link
							>
						</div>
					{/if}
					{#if r.warnings?.length}
						<div>
							<h4 class="mm-heading-sm">Warnings</h4>
							<ul class="messages">
								{#each r.warnings as w, i (i)}
									<li><code class="mm-mono">{w.code}</code>: {messageText(w)}</li>
								{/each}
							</ul>
						</div>
					{/if}
				</div>
			</section>
		{/each}
	</section>

	<p class="report">
		<mm-link href={reportUrl(view.id)} external>Report this plugin</mm-link>
	</p>
{/if}

<style>
	.intro {
		display: grid;
		gap: var(--space-1);
	}
	.intro p {
		margin: 0;
	}
	.tags {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}
	.notice {
		display: block;
		margin-block-start: var(--space-6);
	}
	.releases {
		display: grid;
		gap: var(--space-4);
		max-inline-size: 64rem;
		margin-block-start: var(--space-8);
	}
	.releases h2 {
		margin: 0;
	}
	.release .mm-panel__head {
		justify-content: space-between;
	}
	.body {
		display: grid;
		gap: var(--space-3);
	}
	.body p,
	.body h4 {
		margin: 0;
	}
	.checks {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-6);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.checks li {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}
	.check-label {
		font: var(--text-label);
	}
	.messages {
		margin: var(--space-1) 0 0;
		padding-inline-start: var(--space-5);
		font: var(--text-dense);
	}
	.messages li + li {
		margin-block-start: var(--space-1);
	}
	.report {
		margin-block-start: var(--space-6);
	}
</style>
