<script lang="ts">
	import { formatDurationMs as formatSpotifyMs } from '$lib/format';
	import { resolveSpotifyCornerLayout } from '$lib/spotify';
	import type {
		CornerPosition,
		OverlayState,
		SceneId,
		SpotifyNowPlayingLive
	} from '$lib/types';

	const CORNER_POSITIONS: { id: CornerPosition; label: string }[] = [
		{ id: 'top-left', label: 'Top-Left' },
		{ id: 'top-center', label: 'Top-Center' },
		{ id: 'top-right', label: 'Top-Right' },
		{ id: 'bottom-left', label: 'Bottom-Left' },
		{ id: 'bottom-center', label: 'Bottom-Center' },
		{ id: 'bottom-right', label: 'Bottom-Right' }
	];

	let {
		overlay,
		spotifyLive,
		scenes,
		spotifyEnabled = $bindable(),
		spotifyClientId = $bindable(),
		spotifyClientSecretInput = $bindable(),
		spotifyHasClientSecret,
		spotifySecretMasked,
		spotifyRedirectUri = $bindable(),
		spotifySuggestedRedirectUri,
		spotifyHasRefreshToken,
		spotifyHasPlaybackControl,
		spotifyAccountName,
		savingSpotify,
		connectingSpotify,
		showSpotifyManual = $bindable(),
		manualSpotifyCode = $bindable(),
		onUpdateState,
		onToggleCornerOverlayScene,
		onSetSpotifyCornerPosition,
		onSetSpotifyCornerOffset,
		onResetAllSpotifyLayouts,
		onSaveSpotifyConfig,
		onConnectSpotifyAccount,
		onSubmitManualSpotifyCode,
		onCopyText
	}: {
		overlay: OverlayState;
		spotifyLive: SpotifyNowPlayingLive;
		scenes: ReadonlyArray<{ id: SceneId; label: string; key: string }>;
		spotifyEnabled: boolean;
		spotifyClientId: string;
		spotifyClientSecretInput: string;
		spotifyHasClientSecret: boolean;
		spotifySecretMasked: string;
		spotifyRedirectUri: string;
		spotifySuggestedRedirectUri: string;
		spotifyHasRefreshToken: boolean;
		spotifyHasPlaybackControl: boolean;
		spotifyAccountName: string | null;
		savingSpotify: boolean;
		connectingSpotify: boolean;
		showSpotifyManual: boolean;
		manualSpotifyCode: string;
		onUpdateState: (fn: (d: OverlayState) => void) => void;
		onToggleCornerOverlayScene: (target: 'casters' | 'spotify', sceneId: SceneId) => void;
		onSetSpotifyCornerPosition: (sceneId: SceneId, position: CornerPosition) => void;
		onSetSpotifyCornerOffset: (
			sceneId: SceneId,
			axis: 'offsetX' | 'offsetY',
			rawValue: string
		) => void;
		onResetAllSpotifyLayouts: () => void;
		onSaveSpotifyConfig: (action?: 'save' | 'poll' | 'disconnect') => void;
		onConnectSpotifyAccount: () => void;
		onSubmitManualSpotifyCode: () => void;
		onCopyText: (text: string, okMsg: string, errMsg: string) => void;
	} = $props();
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">Spotify Now Playing</h2>
			<p class="muted">
				Server-side Official Spotify Web API poller with per-scene corner positioning on the 1920×1080 overlay.
			</p>
		</div>
		<div class="row-wrap">
			<div class="conn-pill" class:online={spotifyLive.status === 'playing'}>
				<span class="conn-dot"></span>
				<span>
					{spotifyLive.status === 'playing'
						? `Playing${spotifyLive.accountName ? ` (${spotifyLive.accountName})` : ''}`
						: spotifyLive.status === 'paused'
							? 'Paused'
							: spotifyLive.status === 'idle'
								? 'Spotify Idle'
								: spotifyLive.status === 'error'
									? 'Spotify Error'
									: spotifyLive.connected
										? 'Connected'
										: 'Not Connected'}
				</span>
			</div>
			<button
				class="btn"
				disabled={savingSpotify || !spotifyHasRefreshToken}
				onclick={() => onSaveSpotifyConfig('poll')}
			>
				{savingSpotify ? 'Polling...' : 'Poll Now'}
			</button>
		</div>
	</div>

	<div class="sub-box">
		<div class="row-between">
			<span class="field-label">Current Playback</span>
			{#if spotifyLive.track || spotifyLive.autoPaused}
				<div class="row-wrap">
					{#if spotifyLive.autoPaused}<span class="mini-tag">Auto-paused</span>{/if}
					{#if spotifyLive.track}
						<span class="mini-tag" class:pick={spotifyLive.track.isPlaying}>
							{spotifyLive.track.isPlaying ? 'Playing' : 'Paused'}
						</span>
					{/if}
				</div>
			{/if}
		</div>
		{#if spotifyLive.track}
			<div class="spotify-live-strip">
				{#if spotifyLive.track.albumArtUrl}
					<img
						src={spotifyLive.track.albumArtUrl}
						alt={spotifyLive.track.title}
						class="spotify-live-cover"
					/>
				{/if}
				<div class="spotify-track-meta">
					<strong>{spotifyLive.track.title}</strong>
					<span class="muted">
						{spotifyLive.track.artists} ({formatSpotifyMs(spotifyLive.track.progressMs)} / {formatSpotifyMs(spotifyLive.track.durationMs)})
					</span>
				</div>
			</div>
		{:else if spotifyLive.error}
			<p class="muted">{spotifyLive.error}</p>
		{:else}
			<p class="muted">
				{spotifyLive.connected
					? 'No active track detected on Spotify right now.'
					: 'Connect your Spotify Premium account below to display live playback.'}
			</p>
		{/if}
	</div>

	<div class="sub-box">
		<div class="row-wrap">
			{#each [
				['cornerEnabled', 'Corner Overlay', Boolean(overlay.spotify.cornerEnabled)],
				['hideWhenPaused', 'Hide When Paused', Boolean(overlay.spotify.hideWhenPaused)],
				['showAlbumArt', 'Album Art', overlay.spotify.showAlbumArt !== false],
				['autoPauseOnInactiveScene', 'Auto-Pause', overlay.spotify.autoPauseOnInactiveScene !== false],
				['autoResumeOnActiveScene', 'Auto-Resume', overlay.spotify.autoResumeOnActiveScene !== false],
				['previewSample', 'Preview Sample Track', Boolean(overlay.spotify.previewSample)]
			] as const as [key, lbl, isOn]}
				<button
					class="btn"
					class:active-toggle={isOn}
					onclick={() =>
						onUpdateState((d) => {
							d.spotify[key] = !isOn;
						})}
				>
					{lbl}: {isOn ? 'On' : 'Off'}
				</button>
			{/each}
			<button class="btn" onclick={onResetAllSpotifyLayouts}>Reset All Positions</button>
		</div>

		<div class="col-sm">
			{#each scenes as sc (sc.id)}
				{@const isShown = overlay.spotify.cornerScenes.includes(sc.id)}
				{@const isLive = overlay.scene === sc.id}
				{@const layout = resolveSpotifyCornerLayout(overlay.spotify, sc.id)}
				<div class="corner-scene-row" class:is-live={isLive} class:is-hidden={!isShown}>
					<button
						class="act-btn"
						class:selected={isShown}
						onclick={() => onToggleCornerOverlayScene('spotify', sc.id)}
					>
						{isShown ? 'On' : 'Off'}
					</button>
					<div class="corner-scene-name">
						<strong>{sc.label}</strong>
						{#if isLive}<span class="mini-tag pick">Live</span>{/if}
					</div>
					<div class="corner-scene-controls">
						<select
							class="corner-select"
							aria-label={`${sc.label} spotify anchor`}
							value={layout.position}
							onchange={(e) =>
								onSetSpotifyCornerPosition(
									sc.id,
									(e.target as HTMLSelectElement).value as CornerPosition
								)}
						>
							{#each CORNER_POSITIONS as pos}<option value={pos.id}>{pos.label}</option>{/each}
						</select>
						<label class="corner-offset">
							<span>X</span>
							<input
								type="number"
								step="4"
								min="-960"
								max="1920"
								value={layout.offsetX}
								oninput={(e) =>
									onSetSpotifyCornerOffset(
										sc.id,
										'offsetX',
										(e.target as HTMLInputElement).value
									)}
							/>
						</label>
						<label class="corner-offset">
							<span>Y</span>
							<input
								type="number"
								step="4"
								min="-540"
								max="1080"
								value={layout.offsetY}
								oninput={(e) =>
									onSetSpotifyCornerOffset(
										sc.id,
										'offsetY',
										(e.target as HTMLInputElement).value
									)}
							/>
						</label>
						<button
							class="act-btn"
							onclick={() => onSetSpotifyCornerPosition(sc.id, 'bottom-right')}
						>
							Reset
						</button>
					</div>
				</div>
			{/each}
		</div>
		<p class="muted">
			Each scene stores its own anchor and pixel offsets on the 1920×1080 stage (X/Y are edge margins, or horizontal nudge from center for Center anchors).
		</p>
	</div>

	<div class="sub-box">
		<div class="row-between">
			<div>
				<span class="field-label">Spotify Developer App (OAuth 2.0)</span>
				<p class="muted">Stored in <code>spotify.config.json</code> (0600) on the server only.</p>
			</div>
			{#if spotifyAccountName}<span class="mini-tag pick">Account: {spotifyAccountName}</span>{/if}
		</div>
		<div class="grid-2">
			<label class="field">
				<span>Client ID</span>
				<input type="text" placeholder="Spotify App Client ID" bind:value={spotifyClientId} />
			</label>
			<label class="field">
				<span>
					Client Secret {spotifyHasClientSecret ? `(saved: ${spotifySecretMasked})` : ''}
				</span>
				<input
					type="password"
					placeholder={spotifyHasClientSecret
						? 'Leave blank to keep saved secret'
						: 'Paste Spotify Client Secret'}
					bind:value={spotifyClientSecretInput}
				/>
			</label>
		</div>
		<div class="field">
			<span>Redirect URI (register this exact URL in Spotify Dashboard)</span>
			<div class="lookup-row">
				<input
					type="text"
					placeholder={spotifySuggestedRedirectUri || 'http://127.0.0.1:3000/api/spotify/callback'}
					bind:value={spotifyRedirectUri}
				/>
				<button
					class="btn"
					type="button"
					onclick={() => (spotifyRedirectUri = spotifySuggestedRedirectUri)}
				>
					Use Suggested
				</button>
				<button
					class="btn"
					type="button"
					onclick={() =>
						onCopyText(
							spotifyRedirectUri.trim() || spotifySuggestedRedirectUri,
							'Copied Spotify Redirect URI',
							'Could not copy Redirect URI automatically'
						)}
				>
					Copy URI
				</button>
			</div>
			<p class="muted">
				Spotify rejects <code>localhost</code>. Use an <code>https://</code> domain or loopback <code>http://127.0.0.1:...</code>.
			</p>
		</div>
		<div class="row-wrap">
			<button
				class="btn"
				class:active-toggle={spotifyEnabled}
				onclick={() => (spotifyEnabled = !spotifyEnabled)}
			>
				Polling: {spotifyEnabled ? 'On' : 'Off'}
			</button>
			<button
				class="btn"
				disabled={savingSpotify}
				onclick={() => onSaveSpotifyConfig('save')}
			>
				{savingSpotify ? 'Saving...' : 'Save Credentials'}
			</button>
			<button
				class="btn primary"
				disabled={connectingSpotify}
				onclick={onConnectSpotifyAccount}
			>
				{connectingSpotify
					? 'Redirecting...'
					: spotifyHasRefreshToken
						? 'Reconnect Spotify'
						: 'Connect Spotify Account'}
			</button>
			{#if spotifyHasRefreshToken}
				<button
					class="btn danger"
					disabled={savingSpotify}
					onclick={() => onSaveSpotifyConfig('disconnect')}
				>
					Disconnect
				</button>
			{/if}
			<button
				class="btn"
				type="button"
				onclick={() => (showSpotifyManual = !showSpotifyManual)}
			>
				{showSpotifyManual ? 'Hide Manual Code' : 'Manual Code'}
			</button>
		</div>
		{#if spotifyHasRefreshToken && !spotifyHasPlaybackControl}
			<p class="muted">
				Click <strong>Reconnect Spotify</strong> once to grant playback control for Auto-Pause / Auto-Resume.
			</p>
		{/if}
		{#if showSpotifyManual}
			<div class="field">
				<span>Paste Redirected Callback URL or Code</span>
				<div class="lookup-row">
					<input
						type="text"
						placeholder="http://127.0.0.1:3000/api/spotify/callback?code=..."
						bind:value={manualSpotifyCode}
					/>
					<button
						class="btn primary"
						disabled={connectingSpotify || !manualSpotifyCode.trim()}
						onclick={onSubmitManualSpotifyCode}
					>
						Complete Auth
					</button>
				</div>
			</div>
		{/if}
	</div>
</div>
