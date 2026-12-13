<script lang="ts">
	import { getCasterDockBay, MOCK_CASTERS_MEMBERS } from '$lib/casters';
	import { DEFAULT_FALLBACK_AVATAR } from '$lib/services/beatkhanaProcessor';
	import type { DiscordCastersLive, OverlayState, SceneId } from '$lib/types';
	import DebouncedInput from './DebouncedInput.svelte';

	let {
		overlay,
		castersLive,
		scenes,
		discordEnabled = $bindable(),
		discordChannelId = $bindable(),
		discordBotTokenInput = $bindable(),
		discordHasToken,
		discordTokenMasked,
		discordChannelStatus,
		savingDiscordCreds,
		onUpdateState,
		onPatchDebounced,
		onSetScene,
		onToggleCornerOverlayScene,
		onToggleExcludeCaster,
		onAssignCasterSlot,
		onSaveDiscordConfig,
		onToggleDiscordEnabled
	}: {
		overlay: OverlayState;
		castersLive: DiscordCastersLive;
		scenes: ReadonlyArray<{ id: SceneId; label: string; key: string }>;
		discordEnabled: boolean;
		discordChannelId: string;
		discordBotTokenInput: string;
		discordHasToken: boolean;
		discordTokenMasked: string;
		discordChannelStatus: { ok: boolean; channelName: string | null; error: string | null } | null;
		savingDiscordCreds: boolean;
		onUpdateState: (fn: (d: OverlayState) => void) => void;
		onPatchDebounced: (key: string, fn: (d: OverlayState) => void, delayMs?: number) => void;
		onSetScene: (scene: SceneId) => void;
		onToggleCornerOverlayScene: (target: 'casters' | 'spotify', sceneId: SceneId) => void;
		onToggleExcludeCaster: (userId: string) => void;
		onAssignCasterSlot: (slot: 1 | 2, userId: string) => void;
		onSaveDiscordConfig: (action?: 'save' | 'verify') => void;
		onToggleDiscordEnabled: () => void;
	} = $props();

	const mockOn = $derived(Boolean(overlay.casters.mockEnabled));
	const rosterMembers = $derived(mockOn ? MOCK_CASTERS_MEMBERS : castersLive.members);
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">Casters &amp; Discord Announcer</h2>
			<p class="muted">
				Casters &amp; speaking state sync live from BeatKhana!'s bot; our bot posts Protect actions to Discord.
			</p>
		</div>
		<div class="row-wrap">
			<div class="conn-pill" class:online={castersLive.status === 'voice_connected'}>
				<span class="conn-dot"></span>
				<span>
					{castersLive.status === 'voice_connected'
						? `BeatKhana! Casters Live${castersLive.channelName ? ` (${castersLive.channelName})` : ''}`
						: castersLive.status === 'ready'
							? 'BeatKhana! Ready'
							: 'Connect BeatKhana! Match'}
				</span>
			</div>
			<button class="btn primary" onclick={() => onSetScene('casters')}>Show Casters Scene</button>
		</div>
	</div>

	<div class="sub-box">
		<div class="row-wrap">
			<button
				class="btn"
				class:active-toggle={overlay.casters.cornerEnabled}
				onclick={() =>
					onUpdateState((d) => {
						d.casters.cornerEnabled = !d.casters.cornerEnabled;
					})}
			>
				Casters Dock: {overlay.casters.cornerEnabled ? 'On' : 'Off'}
			</button>
			<button
				class="btn"
				class:active-toggle={mockOn}
				onclick={() =>
					onUpdateState((d) => {
						d.casters.mockEnabled = !d.casters.mockEnabled;
					})}
			>
				Mock Casters: {mockOn ? 'On' : 'Off'}
			</button>
		</div>
		<div class="col-sm">
			{#each scenes.filter((s) => s.id !== 'casters') as sc (sc.id)}
				{@const isShown = overlay.casters.cornerScenes.includes(sc.id)}
				{@const isLive = overlay.scene === sc.id}
				<div class="corner-scene-row" class:is-live={isLive} class:is-hidden={!isShown}>
					<button
						class="act-btn"
						class:selected={isShown}
						onclick={() => onToggleCornerOverlayScene('casters', sc.id)}
					>
						{isShown ? 'On' : 'Off'}
					</button>
					<div class="corner-scene-name">
						<strong>{sc.label}</strong>
						{#if isLive}<span class="mini-tag pick">Live</span>{/if}
					</div>
					<span class="mini-tag">{getCasterDockBay(sc.id).label}</span>
				</div>
			{/each}
		</div>
		<p class="muted">
			Built-in framed Commentary Bay embedded directly into each scene's layout — automatically reclaims scene space when toggled off.
		</p>
	</div>

	<div class="sub-box">
		<div class="row-between">
			<span class="field-label">
				{mockOn ? 'Mock Casters Roster' : 'BeatKhana! Casters Roster'} ({rosterMembers.length})
			</span>
			<div class="row-wrap">
				<button
					class="btn"
					disabled={mockOn}
					onclick={() =>
						onUpdateState((d) => {
							d.casters.slot1UserId = null;
							d.casters.slot2UserId = null;
						})}
				>
					Auto Slots
				</button>
				<button
					class="btn"
					disabled={mockOn}
					onclick={() =>
						onUpdateState((d) => {
							[d.casters.slot1UserId, d.casters.slot2UserId] = [
								d.casters.slot2UserId,
								d.casters.slot1UserId
							];
						})}
				>
					Swap Slot 1 / 2
				</button>
			</div>
		</div>
		{#if mockOn}
			<p class="muted">
				Mock preview is isolated from real caster slot &amp; hide settings so live assignments stay intact.
			</p>
		{/if}
		{#if rosterMembers.length === 0}
			<p class="muted">
				No casters reported yet — enable BeatKhana! Live Mode on a match with a Casters Channel or assigned casters.
			</p>
		{:else}
			<div class="col-sm">
				{#each rosterMembers as m (m.id)}
					{@const isExcluded = !mockOn && overlay.casters.excludedUserIds.includes(m.id)}
					{@const isSlot1 = !mockOn && overlay.casters.slot1UserId === m.id}
					{@const isSlot2 = !mockOn && overlay.casters.slot2UserId === m.id}
					<div class="history-row">
						<img
							src={m.avatarUrl || DEFAULT_FALLBACK_AVATAR}
							alt={m.displayName}
							class="caster-roster-avatar"
							class:speaking={m.speaking}
						/>
						<strong class="history-map trunc">{m.displayName}</strong>
						<span
							class="mini-tag"
							class:pick={m.speaking}
							class:ban={!m.speaking && (m.selfMute || m.serverMute)}
						>
							{m.speaking ? 'Speaking' : m.selfMute || m.serverMute ? 'Muted' : 'Silent'}
						</span>
						<button
							class="act-btn"
							disabled={mockOn}
							class:selected={isSlot1}
							onclick={() => onAssignCasterSlot(1, m.id)}
						>
							{isSlot1 ? 'Slot 1 ✓' : 'Slot 1'}
						</button>
						<button
							class="act-btn"
							disabled={mockOn}
							class:selected={isSlot2}
							onclick={() => onAssignCasterSlot(2, m.id)}
						>
							{isSlot2 ? 'Slot 2 ✓' : 'Slot 2'}
						</button>
						<button
							class="act-btn"
							disabled={mockOn}
							class:ban={isExcluded}
							onclick={() => onToggleExcludeCaster(m.id)}
						>
							{isExcluded ? 'Hidden' : 'Hide'}
						</button>
					</div>
				{/each}
			</div>
		{/if}
	</div>

	<div class="grid-2">
		{#each [
			['headline', 'Casters Scene Headline'],
			['subtitle', 'Casters Scene Subtitle']
		] as const as [key, lbl]}
			<label class="field">
				<span>{lbl}</span>
				<DebouncedInput
					value={overlay.casters[key]}
					oninputValue={(v) =>
						onPatchDebounced(`cas-${key}`, (d) => {
							d.casters[key] = v;
						})}
				/>
			</label>
		{/each}
	</div>

	<div class="sub-box">
		<div class="row-between">
			<div>
				<span class="field-label">Discord Protect Announcer (Saba Cup Bot)</span>
				<p class="muted">
					Posts <code>&lt;Player&gt; Protected &lt;Map Name&gt; (&lt;Map Code&gt;)</code> to Discord whenever you Protect a map.
				</p>
			</div>
			{#if discordChannelStatus}
				<span
					class="mini-tag"
					class:pick={discordChannelStatus.ok}
					class:ban={!discordChannelStatus.ok}
				>
					{discordChannelStatus.ok
						? `Verified #${discordChannelStatus.channelName}`
						: (discordChannelStatus.error ?? 'Error')}
				</span>
			{/if}
		</div>
		<div class="grid-2">
			<label class="field">
				<span>Protect Text Channel ID</span>
				<input type="text" placeholder="Discord Text Channel ID" bind:value={discordChannelId} />
			</label>
			<label class="field">
				<span>Bot Token {discordHasToken ? `(saved: ${discordTokenMasked})` : ''}</span>
				<input
					type="password"
					placeholder={discordHasToken ? 'Leave blank to keep saved token' : 'Paste Discord Bot Token'}
					bind:value={discordBotTokenInput}
				/>
			</label>
		</div>
		<div class="row-wrap">
			<button
				class="btn"
				class:active-toggle={discordEnabled}
				disabled={savingDiscordCreds}
				onclick={onToggleDiscordEnabled}
			>
				Protect Bot: {discordEnabled ? 'On' : 'Off'}
			</button>
			<button
				class="btn primary"
				disabled={savingDiscordCreds}
				onclick={() => onSaveDiscordConfig('save')}
			>
				{savingDiscordCreds ? 'Saving...' : 'Save Config'}
			</button>
			<button
				class="btn"
				disabled={savingDiscordCreds}
				onclick={() => onSaveDiscordConfig('verify')}
			>
				Verify Channel
			</button>
		</div>
	</div>
</div>
