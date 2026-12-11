<script lang="ts">
	import { getVisibleCasters } from '$lib/casters';
	import BroadcastTopBar from './BroadcastTopBar.svelte';
	import SabaMark from './SabaMark.svelte';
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
	const voiceActive = $derived(Boolean(overlay.casters.mockEnabled || live.status === 'voice_connected'));
</script>

<section class="casters-scene">
	<div class="ov-grid-frame" aria-hidden="true"><div class="v-seam"></div></div>

	<!-- Top Broadcast Band -->
	<BroadcastTopBar
		tournamentName={overlay.tournamentName}
		roundName={overlay.roundName}
		bestOf={overlay.bestOf}
		p1Name={overlay.p1.name}
		p2Name={overlay.p2.name}
	/>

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
			<div class="empty-stage">
				<div class="ghost-casters" aria-hidden="true">
					<div class="ghost-card">
						<div class="ghost-avatar"><SabaMark variant="light" class="ghost-mark" /></div>
						<div class="ghost-footer">
							<span class="ghost-line ghost-line-name"></span>
							<span class="ghost-line ghost-line-handle"></span>
						</div>
					</div>
					<div class="ghost-card">
						<div class="ghost-avatar"><SabaMark variant="light" class="ghost-mark" /></div>
						<div class="ghost-footer">
							<span class="ghost-line ghost-line-name"></span>
							<span class="ghost-line ghost-line-handle"></span>
						</div>
					</div>
				</div>
				<div class="empty-copy">
					<div class="empty-title display">Waiting for Casters</div>
					<div class="empty-sub">
						{#if live.channelName}
							Connected to #{live.channelName} — caster cards appear here when members join voice
						{:else if live.status === 'error' && live.error}
							{live.error}
						{:else}
							Join the Discord caster voice channel — caster cards appear here when members connect
						{/if}
					</div>
				</div>
			</div>
		{:else}
			{#each casters as member, idx (member.id)}
				{@const isMuted = member.selfMute || member.serverMute}
				<article
					class="caster-card"
					class:speaking={member.speaking}
					class:no-voice={!voiceActive}
					style="--stagger: {idx * 65}ms"
				>
					<div class="card-edge"></div>

					<div class="avatar-box">
						<img src={member.avatarUrl || '/saba-mark-white.png'} alt={member.displayName} />

						{#if isMuted}
							<div class="state-badge muted-badge display">Muted</div>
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
		<div class="vc-pill" aria-label={voiceActive ? 'Voice connected' : 'Voice disconnected'}>
			<span class="vc-dot" class:online={voiceActive}></span>
			<span>
				{overlay.casters.mockEnabled
					? 'Mock Casters Active'
					: voiceActive
						? live.channelName
							? `Voice Live — #${live.channelName}`
							: 'Voice Connected'
						: 'Voice Offline'}
			</span>
		</div>
		{#if casters.length > 0}
			<div class="desk-count tabular">
				{casters.length} {casters.length === 1 ? 'Caster' : 'Casters'} On Desk
			</div>
		{/if}
	</footer>
</section>

<style>
	.casters-scene {
		width: 1920px;
		height: 1080px;
		background: var(--bg-ground);
		color: var(--ink-primary);
		display: flex;
		flex-direction: column;
		position: relative;
		overflow: hidden;
	}

	.v-seam {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		width: 1px;
		background: rgba(255, 255, 255, 0.08);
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
		background: var(--bg-plate);
		border: 2px solid rgba(255, 255, 255, 0.22);
		display: flex;
		flex-direction: column;
		position: relative;
		transition:
			border-color 180ms var(--ease-snap),
			background 180ms var(--ease-snap),
			transform 180ms var(--ease-snap),
			box-shadow 180ms var(--ease-snap);
		animation: cardIn 420ms var(--ease-snap) both;
		animation-delay: var(--stagger);
	}

	.casters-stage.compact .caster-card {
		width: 280px;
	}

	.caster-card.speaking {
		background: var(--bg-elevated);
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
		background: var(--bg-ground);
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

	.state-badge.muted-badge {
		background: var(--accent-ban);
		color: var(--ink-primary);
		border: none;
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
		color: var(--ink-secondary);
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
		color: var(--ink-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition: color 180ms var(--ease-snap);
	}

	.caster-card.speaking .caster-handle {
		color: var(--ink-secondary);
	}

	/* Empty State: show the shape of what will appear */
	.empty-stage {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 30px;
	}

	.ghost-casters {
		display: flex;
		gap: 36px;
	}

	.ghost-card {
		width: 340px;
		background: var(--bg-plate);
		border: 2px solid rgba(255, 255, 255, 0.14);
	}

	.ghost-avatar {
		width: 100%;
		aspect-ratio: 1 / 1;
		background: var(--bg-ground);
		border-bottom: 1.5px solid rgba(255, 255, 255, 0.14);
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.ghost-card :global(.ghost-mark) {
		width: 84px;
		height: auto;
		opacity: 0.16;
	}

	.ghost-footer {
		padding: 18px 20px 20px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.ghost-line {
		height: 13px;
		background: rgba(255, 255, 255, 0.16);
	}

	.ghost-line-name { width: 62%; }
	.ghost-line-handle { width: 38%; height: 10px; }

	.empty-copy {
		text-align: center;
		max-width: 720px;
	}

	.empty-title {
		font-size: 24px;
		font-weight: 900;
	}

	.empty-sub {
		margin-top: 10px;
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
		background: var(--bg-ground);
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.desk-count {
		font-size: 14px;
		font-weight: 600;
		color: var(--ink-muted);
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

	@keyframes cardIn {
		from { opacity: 0; transform: translateY(16px); }
		to { opacity: 1; transform: translateY(0); }
	}

	@media (prefers-reduced-motion: reduce) {
		.caster-card {
			animation: none;
			transition: none;
		}
	}
</style>
