<script lang="ts">
	import { tick } from 'svelte';
	import { invalidate } from '$app/navigation';
	import { client } from '$lib/client';
	import Check from 'lucide-svelte/icons/check';
	import Copy from 'lucide-svelte/icons/copy';
	import ExternalLink from 'lucide-svelte/icons/external-link';
	import Eye from 'lucide-svelte/icons/eye';
	import Pencil from 'lucide-svelte/icons/pencil';
	import Refresh from 'lucide-svelte/icons/refresh-cw';
	import TriangleAlert from 'lucide-svelte/icons/triangle-alert';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	const info = $derived(data.integration);
	let copied = $state('');
	let error = $state('');
	let announcement = $state('');
	let busy = $state(false);
	let confirmId = $state('');

	const muted = 'text-surface-500 dark:text-surface-300';

	const status = $derived.by(() => {
		if (info.state === 'starting') return { label: 'Connecting', badge: 'variant-soft-surface' };
		if (info.state === 'error') return { label: 'Needs attention', badge: 'variant-ghost-warning' };
		if (!info.endpoint) return { label: 'Disabled', badge: 'variant-soft-surface' };
		if (!info.allowed) return { label: 'Access needed', badge: 'variant-ghost-warning' };
		if (!info.endpoint.startsWith('https://'))
			return { label: 'Local testing', badge: 'variant-ghost-warning' };
		return { label: 'Available', badge: 'variant-soft-primary' };
	});

	const date = (ms: number) =>
		new Intl.DateTimeFormat('en-CA', {
			dateStyle: 'medium',
			timeStyle: 'short',
			timeZone: 'America/Regina'
		}).format(ms);

	const prompts = [
		{
			title: 'Track inventory',
			text: 'Compare the latest QuickBooks inventory snapshot with the previous one. Flag the largest drops and show both dates.'
		},
		{
			title: 'Review pricing',
			text: 'Summarize pending price changes by supplier. Show flyer items separately and include the last import dates.'
		},
		{
			title: 'Check product images',
			text: 'Look at the images for ten products with recent price changes. Flag any that do not match the product description.'
		},
		{
			title: 'Compare supplier files',
			text: 'Compare the two latest saved Novexco price files and list the largest cost increases. Give me download links for both files.'
		},
		{
			title: 'Fix product errors',
			text: 'Review unresolved product errors and suggest fixes. Wait for my approval before making changes.'
		}
	];

	async function copy(value: string, label: string) {
		try {
			await navigator.clipboard.writeText(value);
			copied = value;
			announcement = `Copied ${label}`;
			error = '';
		} catch {
			error = 'Could not access the clipboard. Select and copy the text manually.';
		}
	}

	async function refresh(id?: string) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			if (id) await client.integrations.revoke.mutate({ id });
			confirmId = '';
			await invalidate('oem3:connections');
			if (id) announcement = 'Access revoked';
		} catch {
			error = 'Could not verify your connections. Refresh to check their status.';
		} finally {
			busy = false;
		}
	}

	/** Opening or closing the confirmation replaces the focused button, so move focus with it. */
	async function setConfirming(id: string, open: boolean) {
		confirmId = open ? id : '';
		await tick();
		document.getElementById(`${open ? 'cancel' : 'revoke'}-${id}`)?.focus();
	}
</script>

<svelte:head><title>AI &amp; Integrations · OEM3</title></svelte:head>
<svelte:window
	onfocus={() => {
		if (!confirmId) void refresh();
	}}
/>

{#snippet copyButton(value: string, label: string)}
	<button
		class="btn btn-sm variant-soft-primary shrink-0"
		type="button"
		aria-label={'Copy ' + label}
		onclick={() => copy(value, label)}
	>
		{#if copied === value}<Check size={15} /><span>Copied</span>{:else}<Copy size={15} /><span
				>Copy</span
			>{/if}
	</button>
{/snippet}

{#snippet copyField(value: string, label: string)}
	<div
		class="flex items-center justify-between gap-3 rounded-lg bg-surface-200/60 py-2 pl-3 pr-2 dark:bg-surface-700"
	>
		<span class="min-w-0 break-all font-mono text-sm">{value}</span>
		{@render copyButton(value, label)}
	</div>
{/snippet}

{#snippet notice(text: string)}
	<div class="flex items-start gap-2 rounded-lg p-3 text-sm variant-ghost-warning">
		<TriangleAlert size={18} class="mt-0.5 shrink-0" />
		<p>{text}</p>
	</div>
{/snippet}

{#snippet step(number: number, title: string, body: import('svelte').Snippet)}
	<li class="flex gap-3 sm:gap-4">
		<span
			class="grid h-7 w-7 shrink-0 place-content-center rounded-full bg-primary-500/10 text-sm font-semibold text-primary-700 dark:text-primary-400"
			aria-hidden="true">{number}</span
		>
		<div class="min-w-0 flex-1 space-y-2 pt-0.5">
			<h4 class="font-semibold">{title}</h4>
			{@render body()}
		</div>
	</li>
{/snippet}

<div class="mx-auto w-full max-w-4xl space-y-10 px-4 py-8 sm:py-10">
	<header class="space-y-2">
		<h1 class="h2 font-semibold">AI &amp; Integrations</h1>
		<p class="max-w-2xl {muted}">
			Connect an AI assistant to OEM3 to search products, build reports and manage everyday work.
		</p>
	</header>

	<p class="sr-only" role="status">{announcement}</p>
	{#if error}
		<p role="alert" class="rounded-lg p-3 text-sm variant-ghost-error">{error}</p>
	{/if}

	<section class="space-y-3" aria-labelledby="server-heading">
		<h2 id="server-heading" class="text-xl font-semibold">MCP server</h2>
		<div class="card space-y-5 p-5 sm:p-6">
			<div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
				<p class="max-w-xl">
					OEM3 shares its data and tools with AI assistants through the Model Context Protocol
					(MCP).
				</p>
				<span class="badge {status.badge}">{status.label}</span>
			</div>

			{#if info.state === 'starting'}
				<p>Checking reporting access. Refresh in a few seconds.</p>
			{:else if info.state === 'error'}
				{@render notice(
					info.detail ?? 'The MCP connection check failed. Contact your OEM3 administrator.'
				)}
			{:else if !info.endpoint}
				{@render notice(
					info.detail ??
						'MCP is disabled on this installation. Ask the OEM3 administrator to enable it.'
				)}
			{/if}
			{#if info.endpoint}
				{#if !info.allowed}
					{#if data.user.permissionLevel === 'admin'}
						<p>
							Enable MCP access for {data.user.username} in the
							<a class="anchor" href="/app/admin">Admin Panel</a>.
						</p>
					{:else}
						{@render notice(
							`Ask the OEM3 administrator to enable connector access for ${data.user.username}.`
						)}
					{/if}
				{:else if !info.endpoint.startsWith('https://')}
					{@render notice(
						'This endpoint is for local testing. Open the production OEM3 site to copy a public HTTPS address for Claude web.'
					)}
				{/if}
				<div class="space-y-2">
					<h3 class="text-sm font-semibold">Server URL</h3>
					{@render copyField(info.endpoint, 'server URL')}
				</div>
			{/if}

			<dl class="grid gap-4 border-t border-surface-400/30 pt-5 text-sm sm:grid-cols-2 sm:gap-6">
				<div class="space-y-1">
					<dt class="font-semibold">Your maximum access</dt>
					<dd class={muted}>
						{info.access === 'write'
							? 'Read and write'
							: info.access === 'read'
								? 'Read only'
								: 'Disabled'}
					</dd>
				</div>
				<div class="space-y-1">
					<dt class="font-semibold">Reporting connection</dt>
					<dd class={muted}>
						{info.state === 'ready'
							? 'Verified'
							: info.state === 'starting'
								? 'Connecting'
								: info.state === 'error'
									? 'Check failed'
									: 'Disabled'}
					</dd>
				</div>
				<div class="space-y-1">
					<dt class="font-semibold">Sign-in</dt>
					<dd class={muted}>
						OAuth with your OEM3 account. You choose the access level for each connection.
					</dd>
				</div>
				<div class="space-y-1">
					<dt class="font-semibold">Supported clients</dt>
					<dd class={muted}>
						Claude only for now. Other MCP clients cannot sign in until OEM3 adds support for them.
					</dd>
				</div>
			</dl>
		</div>
	</section>

	{#if info.endpoint}
		<section class="space-y-3" aria-labelledby="setup-heading">
			<h2 id="setup-heading" class="text-xl font-semibold">Set up a client</h2>
			<div class="card space-y-6 p-5 sm:p-6">
				<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					<h3 class="text-lg font-semibold">Claude</h3>
					<a
						class="anchor inline-flex items-center gap-1.5 text-sm"
						target="_blank"
						rel="noreferrer"
						href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp"
						>Claude’s setup guide <ExternalLink size={14} /></a
					>
				</div>
				<ol class="space-y-6">
					{#snippet addConnector()}
						<p>
							Open <a
								class="anchor"
								target="_blank"
								rel="noreferrer"
								href="https://claude.ai/settings/connectors">Claude’s connector settings</a
							>
							and add a custom web connector named <strong>OEM3</strong>.
						</p>
					{/snippet}
					{#snippet enterUrl()}
						<p>Paste the <strong>server URL</strong> shown above as the MCP server URL.</p>
					{/snippet}
					{#snippet enterClient()}
						<p>
							Choose <strong>OAuth</strong>, then <strong>Your own OAuth client</strong>. Enter this
							client ID and leave the secret blank.
						</p>
						{@render copyField(info.clientId, 'Claude client ID')}
						<p class="text-sm {muted}">This client ID works with Claude only.</p>
					{/snippet}
					{#snippet signIn()}
						<p>
							Click <strong>Connect</strong>, sign in to OEM3 and choose an access level. Then
							enable OEM3 in your Claude chat.
						</p>
					{/snippet}
					{@render step(1, 'Add a connector', addConnector)}
					{@render step(2, 'Enter the server URL', enterUrl)}
					{@render step(3, 'Set up OAuth', enterClient)}
					{@render step(4, 'Connect and sign in', signIn)}
				</ol>
			</div>
		</section>
	{/if}

	<section class="space-y-3" aria-labelledby="connections-heading">
		<div class="flex items-center justify-between gap-3">
			<h2 id="connections-heading" class="text-xl font-semibold">Your connections</h2>
			<button
				type="button"
				class="btn btn-sm variant-soft"
				aria-label="Refresh connections"
				disabled={busy}
				onclick={() => refresh()}
			>
				<Refresh size={15} class={busy ? 'animate-spin' : ''} /><span>Refresh</span>
			</button>
		</div>
		<div class="card divide-y divide-surface-400/30">
			{#each info.connections as conn (conn.id)}
				<div class="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between sm:px-6">
					<div class="min-w-0 space-y-1.5">
						<div class="flex flex-wrap items-center gap-2">
							<h3 class="font-semibold">Claude</h3>
							<span class="badge {conn.write ? 'variant-ghost-warning' : 'variant-soft-primary'}"
								>{conn.write ? 'Read and write' : 'Read only'}</span
							>
						</div>
						<p class="break-all text-sm {muted}">{conn.resource}</p>
						<p class="text-sm {muted}">
							{#if conn.connected}Connected {date(conn.connected)}.{/if}
							Expires {date(conn.expires)} unless refreshed.
						</p>
						{#if !info.allowed || conn.resource !== info.endpoint}
							<p class="text-sm font-medium">Access is disabled on this installation.</p>
						{:else if conn.write && info.access === 'read'}
							<p class="text-sm font-medium">
								Your account currently limits this connection to reads.
							</p>
						{/if}
					</div>
					{#if confirmId === conn.id}
						<div class="shrink-0 space-y-2">
							<p id="confirm-{conn.id}" class="text-sm">Stop this connection immediately?</p>
							<div class="flex flex-wrap gap-2 sm:justify-end">
								<button
									type="button"
									id="cancel-{conn.id}"
									class="btn btn-sm variant-soft"
									disabled={busy}
									onclick={() => setConfirming(conn.id, false)}>Cancel</button
								>
								<button
									type="button"
									class="btn btn-sm variant-filled-error"
									aria-describedby="confirm-{conn.id}"
									disabled={busy}
									onclick={() => refresh(conn.id)}>Revoke access</button
								>
							</div>
						</div>
					{:else}
						<button
							type="button"
							id="revoke-{conn.id}"
							class="btn btn-sm variant-ghost-error shrink-0 self-start"
							aria-label="Revoke Claude connection{conn.connected
								? ` from ${date(conn.connected)}`
								: ''}"
							disabled={busy}
							onclick={() => setConfirming(conn.id, true)}>Revoke</button
						>
					{/if}
				</div>
			{:else}
				<p class="p-5 sm:px-6 {muted}">No active connections for {data.user.username}.</p>
			{/each}
		</div>
		<p class="text-sm {muted}">
			To change a connection’s access level, revoke it and connect again. Times are in Regina time.
		</p>
	</section>

	<section class="space-y-3" aria-labelledby="access-heading">
		<h2 id="access-heading" class="text-xl font-semibold">Access levels</h2>
		<div class="card grid divide-y divide-surface-400/30 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
			<div class="space-y-2 p-5 sm:p-6">
				<h3 class="flex flex-wrap items-center gap-2 font-semibold">
					<Eye size={18} class="shrink-0" /> Read only
					<span class="badge variant-soft-primary">Default</span>
				</h3>
				<p class="text-sm">
					The assistant can search, inspect records and report on business data, including private
					label sheets. It can also view product images and open or download saved files.
				</p>
			</div>
			<div class="space-y-2 p-5 sm:p-6">
				<h3 class="flex items-center gap-2 font-semibold">
					<Pencil size={18} class="shrink-0" /> Read and write
				</h3>
				<p class="text-sm">
					The assistant can also change orders, prices and live Shopify listings, including
					deletions. Keep confirmation prompts on in your AI client.
				</p>
			</div>
		</div>
		<p class="text-sm {muted}">
			Viewers can only grant read access. Neither level includes administration.
		</p>
	</section>

	<section class="space-y-3" aria-labelledby="examples-heading">
		<h2 id="examples-heading" class="text-xl font-semibold">Example prompts</h2>
		<ul class="card divide-y divide-surface-400/30">
			{#each prompts as prompt (prompt.title)}
				<li class="flex items-start justify-between gap-4 p-5 sm:px-6">
					<div class="min-w-0 space-y-1">
						<h3 class="font-semibold">{prompt.title}</h3>
						<p class="text-sm">{prompt.text}</p>
					</div>
					{@render copyButton(prompt.text, `prompt: ${prompt.title}`)}
				</li>
			{/each}
		</ul>
	</section>
</div>
