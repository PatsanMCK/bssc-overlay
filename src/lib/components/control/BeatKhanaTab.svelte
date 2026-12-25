<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		getTeamDisplayName,
		parseMatchStartTimeMs,
		resolveMatchSides
	} from '$lib/services/beatkhanaProcessor';
	import {
		saberOptions,
		syncOptions,
		type ReplaySaberModel,
		type ReplaySyncKind
	} from '$lib/replayOptions';
	import type { OverlayState, SceneId } from '$lib/types';
	import DebouncedInput from './DebouncedInput.svelte';

	let {
		overlay,
		wsStatus,
		wsMessage,
		taStatus,
		taMessage,
		savingBkCreds,
		loadingUpcoming,
		bkCredsSavedAt,
		bkRedirectUri,
		upcomingBkMatches,
		onUpdateState,
		onPatchDebounced,
		onNotify,
		onSetScene,
		onToggleBeatKhanaLive,
		onReconnectBeatKhana,
		onSaveBeatKhanaCredentials,
		onStartBeatKhanaOAuth,
		onRefreshBeatKhanaToken,
		onFetchBeatKhanaUpcoming,
		onLoadUpcomingMatchIntoWaiting,
		onSetCountdownUntil,
		onFollowUpcomingMatch,
		formatLocalMatchTime
	}: {
		overlay: OverlayState;
		wsStatus: string;
		wsMessage: string;
		taStatus: string;
		taMessage: string;
		savingBkCreds: boolean;
		loadingUpcoming: boolean;
		bkCredsSavedAt: string | null;
		bkRedirectUri: string;
		upcomingBkMatches: any[];
		onUpdateState: (fn: (d: OverlayState) => void) => void;
		onPatchDebounced: (key: string, fn: (d: OverlayState) => void, delayMs?: number) => void;
		onNotify: (msg: string) => void;
		onSetScene: (scene: SceneId) => void;
		onToggleBeatKhanaLive: (enable: boolean) => void;
		onReconnectBeatKhana: () => void;
		onSaveBeatKhanaCredentials: (silent?: boolean, opts?: { clearToken?: boolean }) => Promise<void>;
		onStartBeatKhanaOAuth: () => void;
		onRefreshBeatKhanaToken: () => void;
		onFetchBeatKhanaUpcoming: () => void;
		onLoadUpcomingMatchIntoWaiting: (match: any) => void;
		onSetCountdownUntil: (targetMs: number, sourceLabel?: string) => void;
		onFollowUpcomingMatch: (guid: string, label: string) => void;
		formatLocalMatchTime: (ms: number | null | undefined) => string;
	} = $props();

	let showBkAdvanced = $state(false);
	let confirmClearToken = $state(false);
	let confirmClearTokenTimer: ReturnType<typeof setTimeout> | null = null;

	function resetConfirmClearToken() {
		if (confirmClearTokenTimer) {
			clearTimeout(confirmClearTokenTimer);
			confirmClearTokenTimer = null;
		}
		confirmClearToken = false;
	}

	async function handleClearTokenClick() {
		if (!confirmClearToken) {
			confirmClearToken = true;
			confirmClearTokenTimer = setTimeout(() => {
				confirmClearToken = false;
				confirmClearTokenTimer = null;
			}, 3500);
			return;
		}
		resetConfirmClearToken();
		onUpdateState((d) => {
			d.beatkhana.authToken = '';
			d.beatkhana.refreshToken = '';
			d.beatkhana.hasAuthToken = false;
			d.beatkhana.hasRefreshToken = false;
		});
		await onSaveBeatKhanaCredentials(true, { clearToken: true });
		onNotify('Cleared saved token');
	}

	onDestroy(resetConfirmClearToken);

	function upcomingMatchLabel(match: any): string {
		const { side1, side2 } = resolveMatchSides(match);
		return `${getTeamDisplayName(side1?.team, 'TBD')} vs ${getTeamDisplayName(side2?.team, 'TBD')}`;
	}
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">BeatKhana! &amp; Replay Compositor</h2>
			<p class="muted">
				Connect live match data, picks/bans, synchronized ChroViewer replays, and real-time TA scores — or stay in Manual Mode anytime.
			</p>
		</div>
		<div class="row-wrap">
			{#if overlay.beatkhana.enabled}
				<button class="btn" onclick={onReconnectBeatKhana}>Reconnect</button>
				<button class="btn danger" onclick={() => onToggleBeatKhanaLive(false)}>
					Switch to Manual Mode
				</button>
			{:else}
				<button class="btn primary" onclick={() => onToggleBeatKhanaLive(true)}>
					Enable BeatKhana! Live Mode
				</button>
			{/if}
		</div>
	</div>

	<div class="grid-2">
		<div
			class="bk-status-card"
			class:ok={wsStatus === 'authenticated'}
			class:err={wsStatus === 'error'}
		>
			<span class="bk-k">BeatKhana! WebSocket</span>
			<strong class="bk-v">{wsMessage}</strong>
		</div>
		<div
			class="bk-status-card"
			class:ok={taStatus === 'in_match' || taStatus === 'connected'}
			class:err={taStatus === 'error'}
		>
			<span class="bk-k">TournamentAssistant (TA)</span>
			<strong class="bk-v">{taMessage}</strong>
		</div>
	</div>

	<div class="row-wrap">
		<button
			class="btn"
			class:active-toggle={overlay.gameplay.replay.enabled}
			onclick={() =>
				onUpdateState((d) => {
					d.gameplay.replay.enabled = !d.gameplay.replay.enabled;
				})}
		>
			Replay Compositor: {overlay.gameplay.replay.enabled ? 'On' : 'Off'}
		</button>
		<button
			class="btn"
			class:active-toggle={overlay.gameplay.simulateLive}
			onclick={() =>
				onUpdateState((d) => {
					d.gameplay.simulateLive = !d.gameplay.simulateLive;
				})}
		>
			{overlay.gameplay.simulateLive ? 'Live Gameplay HUD Simulated' : 'Simulate Live Gameplay HUD'}
		</button>
		<button
			class="btn"
			class:active-toggle={overlay.gameplay.isReplay}
			onclick={() =>
				onUpdateState((d) => {
					d.gameplay.isReplay = !d.gameplay.isReplay;
					d.gameplay.replaySide = d.gameplay.isReplay ? 'left' : null;
					d.gameplay.toBeatAccuracy = d.gameplay.isReplay ? 95.88 : 0;
					d.gameplay.toBeatScore = d.gameplay.isReplay ? 541090 : 0;
				})}
		>
			{overlay.gameplay.isReplay ? 'Replay Banner: On' : 'Preview Replay Banner'}
		</button>
		<button class="btn" onclick={() => onSetScene('gameplay')}>Show Gameplay Scene</button>
	</div>

	<div class="sub-box">
		<span class="field-label">Replay Compositor (ChroViewer Multiview)</span>
		<div class="grid-3">
			<label class="field">
				<span>Sync Mode</span>
				<select
					value={overlay.gameplay.replay.syncKind}
					onchange={(e) => {
						const v = (e.target as HTMLSelectElement).value as ReplaySyncKind;
						onUpdateState((d) => {
							d.gameplay.replay.syncKind = v;
						});
					}}
				>
					{#each syncOptions as opt}<option value={opt.value}>{opt.label}</option>{/each}
				</select>
			</label>
			<label class="field">
				<span>Saber Model</span>
				<select
					value={overlay.gameplay.replay.saber}
					onchange={(e) => {
						const v = (e.target as HTMLSelectElement).value as ReplaySaberModel;
						onUpdateState((d) => {
							d.gameplay.replay.saber = v;
						});
					}}
				>
					{#each saberOptions as opt}<option value={opt.value}>{opt.label}</option>{/each}
				</select>
			</label>
		</div>

		<div class="grid-3">
			{#each [
				['masterVolume', 'Master Volume'],
				['hitsoundVolume', 'Hitsound Volume']
			] as const as [key, lbl]}
				<label class="field">
					<span>{lbl} ({Math.round(overlay.gameplay.replay[key] * 100)}%)</span>
					<input
						type="range"
						aria-label={`Replay ${lbl.toLowerCase()}`}
						min="0"
						max="1"
						step="0.05"
						value={overlay.gameplay.replay[key]}
						oninput={(e) => {
							const v = Number((e.target as HTMLInputElement).value);
							onPatchDebounced(
								`rp-${key}`,
								(d) => {
									d.gameplay.replay[key] = v;
								},
								50
							);
						}}
					/>
				</label>
			{/each}
			<label class="field">
				<span>Wait Timeout (seconds)</span>
				<DebouncedInput
					type="number"
					min={1}
					max={60}
					value={overlay.gameplay.replay.waitSeconds}
					oninputValue={(v) => {
						const val = Math.max(1, Math.min(60, Number(v) || 30));
						onPatchDebounced('rp-wait', (d) => {
							d.gameplay.replay.waitSeconds = val;
						});
					}}
				/>
			</label>
		</div>

		<div class="grid-2">
			{#each ['p1', 'p2'] as const as slot}
				<label class="field">
					<span>{overlay[slot].name} Numeric Platform ID ({slot.toUpperCase()})</span>
					<DebouncedInput
						placeholder={slot === 'p1' ? 'e.g. 76561199105171243' : 'e.g. 76561198873815741'}
						value={overlay[slot].scoresaberId}
						oninputValue={(raw) => {
							const v = raw.trim();
							onPatchDebounced(`pid-${slot}`, (d) => {
								d[slot].scoresaberId = v;
								if (/^\d+$/.test(v)) {
									d[slot].platformIds = [v, ...(d[slot].platformIds ?? []).filter((id) => id !== v)];
								}
							});
						}}
					/>
				</label>
			{/each}
		</div>

		<div class="row-wrap">
			{#each [
				['disableGameUI', 'Hide In-Game HUD (use BSSC broadcast HUD)'],
				['hidePlatform', 'Hide Beat Saber Platform']
			] as const as [key, lbl]}
				<label class="check-field">
					<input
						type="checkbox"
						checked={overlay.gameplay.replay[key]}
						onchange={(e) => {
							const checked = (e.target as HTMLInputElement).checked;
							onUpdateState((d) => {
								d.gameplay.replay[key] = checked;
							});
						}}
					/>
					<span>{lbl}</span>
				</label>
			{/each}
		</div>
	</div>

	<div class="lookup-row">
		<DebouncedInput
			placeholder="BeatKhana! Tournament Slug (e.g. BSSC2026)"
			value={overlay.beatkhana.tournamentSlug}
			oninputValue={(v) =>
				onPatchDebounced('bk-slug', (d) => {
					d.beatkhana.tournamentSlug = v;
				})}
		/>
		<button class="btn" disabled={loadingUpcoming} onclick={onFetchBeatKhanaUpcoming}>
			{loadingUpcoming ? 'Fetching...' : 'Auto-Find GUID & Upcoming Matches'}
		</button>
	</div>

	<div class="grid-3">
		{#each [
			['tournamentGuid', 'Tournament GUID (UUID)', 'Auto-filled from Slug above'],
			['overlayGuid', 'Overlay GUID (optional)', 'From beatkhana.com/overlay/manage/...'],
			['matchGuid', 'Direct Match GUID (optional)', 'Or follow any single match directly']
		] as const as [key, lbl, ph]}
			<label class="field">
				<span>{lbl}</span>
				<DebouncedInput
					placeholder={ph}
					value={overlay.beatkhana[key]}
					oninputValue={(raw) => {
						const v = raw.trim();
						onPatchDebounced(`bk-${key}`, (d) => {
							d.beatkhana[key] = v;
						});
					}}
				/>
			</label>
		{/each}
	</div>

	<div class="sub-box">
		<label class="field">
			<span>BeatKhana! API Key (<code>bk_...</code> — fastest) or OAuth Access Token</span>
			<DebouncedInput
				type="password"
				placeholder="Paste bk_... API key from beatkhana.com/developers, or sign in via OAuth below"
				value={overlay.beatkhana.authToken}
				oninputValue={(raw) => {
					const v = raw.trim();
					onPatchDebounced('bk-tok', (d) => {
						d.beatkhana.authToken = v;
						if (v) d.beatkhana.hasAuthToken = true;
					});
				}}
			/>
		</label>
		<div class="grid-2">
			<label class="field">
				<span>BeatKhana! OAuth Client ID (optional, from beatkhana.com/developers)</span>
				<DebouncedInput
					placeholder="From beatkhana.com/developers -> Applications"
					value={overlay.beatkhana.oauthClientId}
					oninputValue={(raw) => {
						const v = raw.trim();
						onPatchDebounced('bk-cid', (d) => {
							d.beatkhana.oauthClientId = v;
						});
					}}
				/>
			</label>
			<label class="field">
				<span>OAuth Client Secret (leave blank for Public PKCE apps)</span>
				<DebouncedInput
					type="password"
					placeholder="Optional — only for confidential BeatKhana OAuth apps"
					value={overlay.beatkhana.oauthClientSecret}
					oninputValue={(raw) => {
						const v = raw.trim();
						onPatchDebounced('bk-csec', (d) => {
							d.beatkhana.oauthClientSecret = v;
							if (v) d.beatkhana.hasClientSecret = true;
						});
					}}
				/>
			</label>
		</div>

		<div class="row-wrap">
			<button
				class="btn primary"
				disabled={savingBkCreds}
				onclick={() => onSaveBeatKhanaCredentials(false)}
			>
				{savingBkCreds ? 'Saving...' : 'Save Credentials'}
			</button>
			<button class="btn" onclick={onStartBeatKhanaOAuth}>Sign in with BeatKhana! (OAuth)</button>
			{#if overlay.beatkhana.refreshToken || overlay.beatkhana.hasRefreshToken}
				<button class="btn" onclick={onRefreshBeatKhanaToken}>Refresh OAuth Token</button>
			{/if}
			{#if overlay.beatkhana.authToken || overlay.beatkhana.hasRefreshToken}
				<button
					class="btn danger"
					onclick={handleClearTokenClick}
					onblur={resetConfirmClearToken}
				>
					{confirmClearToken ? 'Confirm Clear Token?' : 'Clear Token'}
				</button>
			{/if}
			{#if overlay.beatkhana.tournamentSlug && overlay.beatkhana.overlayGuid}
				<a
					class="btn"
					href={`https://beatkhana.com/overlay/manage/${encodeURIComponent(overlay.beatkhana.tournamentSlug)}/${encodeURIComponent(overlay.beatkhana.overlayGuid)}`}
					target="_blank"
					rel="noreferrer"
				>
					Open BK Overlay Manager
				</a>
				<a
					class="btn"
					href={`https://beatkhana.com/coordinate/${encodeURIComponent(overlay.beatkhana.tournamentSlug)}/${encodeURIComponent(overlay.beatkhana.overlayGuid)}`}
					target="_blank"
					rel="noreferrer"
				>
					Open BK Coordinator
				</a>
			{/if}
			<button class="btn" onclick={() => (showBkAdvanced = !showBkAdvanced)}>
				{showBkAdvanced ? 'Hide Endpoints' : 'Advanced Endpoints'}
			</button>
		</div>

		<p class="muted">
			{#if bkCredsSavedAt}Saved to <code>beatkhana.config.json</code> at {bkCredsSavedAt}. {/if}
			BeatKhana! OAuth Redirect URI: <code>{bkRedirectUri}</code> · Required scopes: <code>{overlay.beatkhana.oauthScopes}</code>
		</p>
	</div>

	{#if showBkAdvanced}
		<div class="grid-2">
			{#each [
				['wsUrl', 'BeatKhana! WebSocket URL'],
				['apiUrl', 'BeatKhana! API URL']
			] as const as [key, lbl]}
				<label class="field">
					<span>{lbl}</span>
					<DebouncedInput
						value={overlay.beatkhana[key]}
						oninputValue={(raw) => {
							const v = raw.trim();
							onPatchDebounced(`bk-${key}`, (d) => {
								d.beatkhana[key] = v;
							});
						}}
					/>
				</label>
			{/each}
		</div>
	{/if}

	{#if upcomingBkMatches.length > 0}
		<div class="sub-box">
			<span class="field-label">Upcoming BeatKhana! Matches ({upcomingBkMatches.length})</span>
			<div class="col-sm">
				{#each upcomingBkMatches as m}
					{@const startMs = parseMatchStartTimeMs(m?.scheduledTime ?? m?.startTime ?? null)}
					<div class="history-row">
						<span class="mini-tag">{m.matchType || m.bracketName || 'Match'}</span>
						{#if startMs}<span class="mini-tag tabular">{formatLocalMatchTime(startMs)}</span>{/if}
						<strong class="history-map trunc">{upcomingMatchLabel(m)}</strong>
						{#if startMs}
							<button
								class="act-btn"
								onclick={() => {
									onLoadUpcomingMatchIntoWaiting(m);
									onSetCountdownUntil(startMs, upcomingMatchLabel(m));
								}}
							>
								Timer to Start
							</button>
						{/if}
						<button class="act-btn" onclick={() => onLoadUpcomingMatchIntoWaiting(m)}>
							Load Waiting
						</button>
						{#if m.guid}
							<button
								class="act-btn pick"
								onclick={() => onFollowUpcomingMatch(String(m.guid), upcomingMatchLabel(m))}
							>
								Follow Live
							</button>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>
