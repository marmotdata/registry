<!--
  The tab row on plugin pages. The parent owns which tab is open and renders each panel as
  role="tabpanel" with id tabpanel-<id> and aria-labelledby tab-<id>.
-->
<script lang="ts" module>
	export interface Tab<Id extends string = string> {
		id: Id;
		label: string;
		icon: string;
		/** Shown beside the label when not null. */
		count: number | null;
	}
</script>

<script lang="ts" generics="T extends string">
	interface Props {
		tabs: Tab<T>[];
		active: T;
		label: string;
		onselect: (id: T) => void;
	}

	let { tabs, active, label, onselect }: Props = $props();

	function onkeydown(e: KeyboardEvent) {
		const i = tabs.findIndex((t) => t.id === active);
		let next: T;
		if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length].id;
		else if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length].id;
		else if (e.key === 'Home') next = tabs[0].id;
		else if (e.key === 'End') next = tabs[tabs.length - 1].id;
		else return;
		e.preventDefault();
		onselect(next);
		(document.getElementById(`tab-${next}`) as HTMLElement | null)?.focus();
	}
</script>

<div class="mm-tabs tabs" role="tablist" tabindex="-1" aria-label={label} {onkeydown}>
	{#each tabs as tab (tab.id)}
		{@const selected = active === tab.id}
		<button
			type="button"
			class="mm-tab"
			role="tab"
			aria-selected={selected}
			aria-controls="tabpanel-{tab.id}"
			id="tab-{tab.id}"
			tabindex={selected ? 0 : -1}
			onclick={() => onselect(tab.id)}
		>
			<mm-icon name={tab.icon}></mm-icon>
			{tab.label}
			{#if tab.count !== null}<span class="mm-tab__count">{tab.count}</span>{/if}
		</button>
	{/each}
</div>

<style>
	.tabs {
		margin-block-end: var(--space-6);
		overflow-x: auto;
	}
</style>
