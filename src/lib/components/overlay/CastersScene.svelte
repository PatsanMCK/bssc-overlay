<script lang="ts">
	import { getVisibleCasters } from '$lib/casters';
	import type { DiscordCastersLive, OverlayState } from '$lib/types';

	let {
		state: overlay,
		live
	}: {
		state: OverlayState;
		live: DiscordCastersLive;
	} = $props();

	const casters = $derived(getVisibleCasters(live, overlay.casters));
	const isCompact = $derived(casters.length > 3);
	const speakingCount = $derived(casters.filter((c) => c.speaking).length);
	const voiceActive = $derived(live.status === 'voice_connected');
</script>

<section class="casters-scene">
	<div class="grid-frame" aria-hidden="true">
		<div class="v-seam"></div>
	</div>

	<!-- Top Broadcast Band -->
	<header class="top-bar">
		<div class="brand-lockup">
			<div class="logo-box">
				<img src="/saba-mark-black.png" alt="BSSC Logo" />
			</div>
			<div class="brand-text">
				<span class="brand-full display">{overlay.tournamentName}</span>
			</div>
		</div>

		<div class="round-pill">
			<span class="round-label display">{overlay.roundName}</span>
			<span class="round-bo display tabular">Bo{overlay.bestOf}</span>
		</div>
	</header>

	<!-- Title Band -->
	<div class="title-band">
		<h1 class="scene-headline display">{overlay.casters.headline || 'Commentary Desk'}</h1>
		{#if overlay.casters.subtitle}
			<p class="scene-subtitle">{overlay.casters.subtitle}</p>
		{/if}
	</div>

	<!-- Main Caster Cards Stage -->
	<main class="casters-stage" class:compact={isCompact}>
		{#if casters.length === 0}
			<div class="empty-card">
				<img src="/saba-mark-white.png" alt="" class="empty-mark" />
				<div class="empty-title display">Waiting for Casters</div>
				<div class="empty-sub">
					{#if live.channelName}
						Connected to #{live.channelName}
					{:else if live.status === 'error' && live.error}
						{live.error}
					{:else}
						Join the Discord caster voice channel to appear here
					{/if}
				</div>
			</div>
		{:else}
			{#each casters as member, idx (member.id)}
				{@const isMuted = member.selfMute || member.serverMute}
				<article
					class="caster-card"
					class:speaking={member.speaking}
					class:no-voice={!voiceActive}
					class:muted-vc={isMuted}
					style="--stagger: {idx * 65}ms"
				>
					<div class="card-edge"></div>

					<div class="avatar-box">
						<img src={member.avatarUrl} alt={member.displayName} />

						{#if member.speaking}
							<div class="state-badge on-air display">
								<span class="live-square"></span>
								<span>LIVE</span>
							</div>
						{:else if isMuted}
							<div class="state-badge muted-badge display">MUTED</div>
						{/if}
					</div>

					<div class="card-footer">
						<div class="caster-name display">{member.displayName}</div>
						{#if member.username && member.username !== member.displayName}
							<div class="caster-handle">@{member.username}</div>
						{/if}
					</div>
				</article>
			{/each}
		{/if}
	</main>

	<!-- Bottom Broadcast Strip -->
	<footer class="bottom-bar">
		<div class="vc-pill">
			<span class="vc-dot" class:online={live.status === 'voice_connected'}></span>
			<span class="vc-label">
				{live.channelName ? `BeatKhana! Casters (${live.channelName})` : 'BeatKhana! Casters'}
			</span>
		</div>

		<div class="roster-count tabular">
			<span>{casters.length} {casters.length === 1 ? 'Caster' : 'Casters'}</span>
			<span class="sep">/</span>
			<span>{speakingCount} Speaking</span>
		</div>
	</footer>
</section>

<style>
	.casters-scene {
		width: 1920px;
		height: 1080px;
		background: #000000;
		color: #ffffff;
		display: flex;
		flex-direction: column;
		position: relative;
		overflow: hidden;
	}

	.grid-frame {
		position: absolute;
		inset: 0;
		pointer-events: none;
		z-index: 0;
	}

	.v-seam {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		width: 1px;
		background: rgba(255, 255, 255, 0.08);
	}

	/* Top Bar */
	.top-bar {
		position: relative;
		z-index: 2;
		height: 108px;
		padding: 0 56px;
		border-bottom: 2px solid #ffffff;
		display: flex;
		align-items: center;
		justify-content: space-between;
		background: #000000;
	}

	.brand-lockup {
		display: flex;
		align-items: center;
		gap: 20px;
	}

	.logo-box {
		width: 58px;
		height: 58px;
		background: #ffffff;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.logo-box img {
		width: 44px;
		height: auto;
	}

	.brand-full {
		font-size: 22px;
		font-weight: 900;
		letter-spacing: -0.02em;
	}

	.round-pill {
		display: flex;
		align-items: center;
		gap: 16px;
		border: 2px solid #ffffff;
		padding: 10px 20px;
		background: #000000;
	}

	.round-label {
		font-size: 16px;
		font-weight: 700;
	}

	.round-bo {
		font-size: 15px;
		font-weight: 900;
		background: #ffffff;
		color: #000000;
		padding: 4px 10px;
	}

	/* Title Band */
	.title-band {
		position: relative;
		z-index: 2;
		padding: 36px 56px 12px;
		text-align: center;
	}

	.scene-headline {
		margin: 0;
		font-size: 46px;
		font-weight: 900;
		letter-spacing: -0.02em;
		line-height: 1.05;
	}

	.scene-subtitle {
		margin: 10px 0 0;
		font-size: 18px;
		font-weight: 500;
		color: var(--ink-secondary);
	}

	/* Stage */
	.casters-stage {
		position: relative;
		z-index: 2;
		flex: 1;
		padding: 24px 64px 40px;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		align-content: center;
		justify-content: center;
		gap: 36px;
	}

	.casters-stage.compact {
		gap: 24px;
	}

	.caster-card {
		width: 340px;
		background: #0a0a0a;
		border: 2px solid rgba(255, 255, 255, 0.22);
		display: flex;
		flex-direction: column;
		position: relative;
		transition:
			border-color 180ms var(--ease-snap),
			background 180ms var(--ease-snap),
			transform 180ms var(--ease-snap),
			box-shadow 180ms var(--ease-snap);
		animation: cardIn 420ms var(--ease-out) both;
		animation-delay: var(--stagger);
	}

	.casters-stage.compact .caster-card {
		width: 280px;
	}

	.caster-card.speaking {
		background: #111111;
		border-color: #ffffff;
		border-width: 3px;
		transform: translate(-3px, -3px);
		box-shadow: 6px 6px 0 #ffffff;
	}

	.card-edge {
		height: 6px;
		width: 100%;
		background: rgba(255, 255, 255, 0.16);
		transition: background 180ms var(--ease-snap);
	}

	.caster-card.speaking .card-edge {
		background: #ffffff;
	}

	.avatar-box {
		width: 100%;
		aspect-ratio: 1 / 1;
		position: relative;
		overflow: hidden;
		background: #050505;
		border-bottom: 1.5px solid rgba(255, 255, 255, 0.16);
	}

	.caster-card.speaking .avatar-box {
		border-bottom-color: #ffffff;
	}

	.avatar-box img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
		filter: grayscale(100%) brightness(0.42) contrast(0.95);
		transition: filter 180ms var(--ease-snap);
	}

	.caster-card.speaking .avatar-box img,
	.caster-card.no-voice .avatar-box img {
		filter: grayscale(0%) brightness(1) contrast(1);
	}

	.caster-card.no-voice {
		border-color: rgba(255, 255, 255, 0.55);
	}

	.caster-card.no-voice .caster-name {
		color: #ffffff;
	}

	.caster-card.no-voice .caster-handle {
		color: var(--ink-secondary);
	}

	.state-badge {
		position: absolute;
		top: 14px;
		right: 14px;
		padding: 6px 12px;
		font-size: 12px;
		font-weight: 900;
		letter-spacing: 0.04em;
		display: inline-flex;
		align-items: center;
		gap: 7px;
	}

	.state-badge.on-air {
		background: #ffffff;
		color: #000000;
		border: 2px solid #000000;
	}

	.live-square {
		width: 8px;
		height: 8px;
		background: var(--accent-pick);
		display: inline-block;
	}

	.state-badge.muted-badge {
		background: rgba(0, 0, 0, 0.88);
		color: rgba(255, 255, 255, 0.72);
		border: 1.5px solid rgba(255, 255, 255, 0.35);
	}

	.card-footer {
		padding: 18px 20px 20px;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.caster-name {
		font-size: 24px;
		font-weight: 900;
		line-height: 1.15;
		color: rgba(255, 255, 255, 0.44);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition: color 180ms var(--ease-snap);
	}

	.casters-stage.compact .caster-name {
		font-size: 20px;
	}

	.caster-card.speaking .caster-name {
		color: #ffffff;
	}

	.caster-handle {
		font-size: 14px;
		font-weight: 500;
		color: rgba(255, 255, 255, 0.28);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition: color 180ms var(--ease-snap);
	}

	.caster-card.speaking .caster-handle {
		color: var(--ink-secondary);
	}

	/* Empty State */
	.empty-card {
		border: 2px solid rgba(255, 255, 255, 0.3);
		background: #080808;
		padding: 48px 64px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 14px;
		text-align: center;
	}

	.empty-mark {
		width: 64px;
		height: auto;
		opacity: 0.45;
	}

	.empty-title {
		font-size: 24px;
		font-weight: 900;
	}

	.empty-sub {
		font-size: 15px;
		color: var(--ink-muted);
	}

	/* Bottom Bar */
	.bottom-bar {
		position: relative;
		z-index: 2;
		height: 68px;
		padding: 0 56px;
		border-top: 2px solid #ffffff;
		background: #000000;
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.vc-pill {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		font-size: 15px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.vc-dot {
		width: 10px;
		height: 10px;
		background: var(--accent-ban);
		display: inline-block;
	}

	.vc-dot.online {
		background: var(--accent-pick);
	}

	.roster-count {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 15px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.sep {
		color: rgba(255, 255, 255, 0.3);
	}

	@keyframes cardIn {
		from {
			opacity: 0;
			transform: translateY(16px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.caster-card {
			animation: none;
			transition: none;
		}
		.avatar-box img,
		.caster-name,
		.caster-handle,
		.card-edge {
			transition: none;
		}
	}
</style>
