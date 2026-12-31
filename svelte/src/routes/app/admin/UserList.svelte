<script lang="ts">
	import Form from '$lib/Form.svelte';
	import Button from '$lib/Button.svelte';
	import { client, subVal } from '$lib/client';
	import Pencil from 'lucide-svelte/icons/pencil';
	import Trash2 from 'lucide-svelte/icons/trash-2';
	import ChangePassword from './ChangePassword.svelte';
	import { getModalStore } from '@skeletonlabs/skeleton';

	const allUsers = subVal(client.users.allSub, { sendInit: true });
	const modalStore = getModalStore();
</script>

<div class="card p-4">
	<h4 class="h4 font-semibold">Users</h4>
	<p class="my-3 max-w-xl text-sm">
		MCP access starts disabled. Read only limits existing connections immediately. Disabling access
		revokes them. Increasing access requires a new connection to use it.
	</p>
	<a class="anchor text-sm" href="/app/integrations">Check MCP status and setup</a>
	<ul class="mt-3">
		{#each $allUsers ?? [] as user (user.username)}
			<li class="variant-glass p-3 rounded-md my-2 flex items-center flex-wrap gap-2">
				<span class="break-all font-semibold text-surface-800 dark:text-surface-100"
					>{user.username}</span
				>
				<span class="text-surface-600 dark:text-surface-200 pl-2"> {user.permissionLevel}</span>
				<span class="flex-grow"></span>
				<button
					class="btn btn-icon"
					disabled={user.username === 'admin'}
					onclick={() =>
						modalStore.trigger({
							type: 'component',
							component: { ref: ChangePassword, props: { username: user.username } }
						})}
				>
					<Pencil />
				</button>
				<Button
					class="btn btn-icon"
					action={client.users.delete}
					successMessage={`Removed "${user.username}"`}
					input={{ username: user.username }}
					disabled={user.username === 'admin'}
					confirm="Delete user and all accompanying data?"
				>
					<Trash2 />
				</Button>
				<div class="w-full">
					{#key user.mcpAccess}
						<Form
							noReset
							action={client.users.setMcpAccess}
							input={{ username: user.username }}
							successMessage="MCP access saved"
						>
							<div class="flex flex-wrap items-center gap-2">
								<label class="flex grow items-center gap-2 text-sm">
									<span class="shrink-0">MCP access</span>
									<select
										class="select flex-1"
										name="access"
										aria-label={'Maximum MCP access for ' + user.username}
										value={user.mcpAccess}
									>
										<option value="disabled">Disabled</option>
										{#if user.permissionLevel && user.permissionLevel !== 'public'}
											<option value="read">Read only</option>
											{#if user.permissionLevel !== 'viewer'}<option value="write"
													>Read and write</option
												>{/if}
										{/if}
									</select>
								</label>
								<button
									class="btn btn-sm variant-soft-primary"
									type="submit"
									aria-label={'Save MCP access for ' + user.username}>Save</button
								>
							</div>
						</Form>
					{/key}
				</div>
			</li>
		{/each}
	</ul>
	{#if $allUsers === undefined}
		<div class="variant-glass h-16 w-full animate-pulse"></div>
	{/if}
</div>
