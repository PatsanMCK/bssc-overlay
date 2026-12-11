<script lang="ts">
	import { getCornerCasters, shouldShowCastersDock } from '$lib/casters';
	import type { CastersOverlaySettings, DiscordCastersLive, SceneId } from '$lib/types';

	let {
		settings,
		live,
		scene,
		variant = 'bay'
	}: {
		settings: CastersOverlaySettings;
		live?: DiscordCastersLive;
		scene: SceneId;
		variant?: 'bay' | 'compact' | 'plate';
	} = $props();

	const visible = $derived(shouldShowCastersDock(live, settings, scene));
	const casters = $derived(visible ? getCornerCasters(live, settings).slice(0, 2) : []);
	const voiceActive = $derived(Boolean(settings.mockEnabled || live?.status === 'voice_connected'));
	const anySpeaking = $derived(voiceActive && casters.some((m) => m.speaking));
	const slotCount = $derived(casters.length >= 2 ? 2 : 1);
</script>

{#if visible}
	<aside
		class="casters-dock variant-{variant}"
		class:is-single={slotCount === 1}
		class:on-air={anySpeaking}
		aria-label="Casters"
	>
		<svg class="winter-dock-snow" viewBox="0 0 360 18" preserveAspectRatio="none" aria-hidden="true">
				<path
					d="M0 8.5 L360 8.5 L360 11.5 C342 11.8 326 13.8 302 13.4 C276 13 252 11.2 224 12.6 C196 14 166 13.8 138 12 C110 10.4 82 13.6 54 13 C32 12.6 16 11.2 0 11.4 Z"
					fill="#9cd6ff"
				/>
				<path
					d="M0 8.5 C16 5.2 38 2.2 66 2.2 C96 2.2 122 6 154 6 C188 6 218 1.8 252 1.8 C286 1.8 318 5.2 360 8.2 L360 10.2 C340 10.6 322 12 298 11.6 C272 11.2 250 9.6 222 11 C194 12.2 166 12.2 138 10.6 C110 9 82 12 54 11.4 C30 11 14 9.8 0 10 Z"
					fill="#f0f7ff"
				/>
		</svg>
		{#if variant !== 'compact'}
			<div class="dock-plate display" class:speaking={anySpeaking}>
				{slotCount === 1 ? 'Caster' : 'Casters'}
			</div>
		{/if}

		<div class="dock-slots" style:--caster-slots={slotCount}>
			{#each casters as member (member.id)}
				{@const isMuted = voiceActive && (member.selfMute || member.serverMute)}
				<div class="dock-caster" class:speaking={member.speaking} class:no-voice={!voiceActive}>
					<span class="speak-bar"></span>
					<img
						src={member.avatarUrl || '/saba-mark-white.png'}
						alt={member.displayName}
						class="dock-pfp"
					/>
					<div class="dock-meta">
						<span class="dock-name display">{member.displayName}</span>
						{#if isMuted}
							<span class="mute-tag">Muted</span>
						{/if}
					</div>
				</div>
			{/each}
		</div>
	</aside>
{/if}

<style>
	.casters-dock {
		position: relative;
		width: 100%;
		min-width: 0;
		background: var(--bg-ground);
		border: 2px solid rgba(255, 255, 255, 0.34);
		display: flex;
		flex-direction: column;
		overflow: hidden;
		transition: border-color 160ms var(--ease-snap);
	}

	.casters-dock.variant-bay,
	.casters-dock.variant-plate,
	.casters-dock.variant-compact {
		overflow: visible;
	}

	.winter-dock-snow {
		display: none;
		position: absolute;
		top: -10px;
		left: -2px;
		width: calc(100% + 4px);
		height: 18px;
		pointer-events: none;
		z-index: 4;
	}

	.casters-dock.on-air,
	.casters-dock.variant-plate {
		border-color: #ffffff;
	}

	.casters-dock.variant-compact {
		flex-direction: row;
		align-items: stretch;
		height: 60px;
	}

	.dock-plate {
		padding: 5px 12px;
		background: #ffffff;
		color: #000000;
		font-size: 12px;
		font-weight: 900;
		line-height: 1.15;
		letter-spacing: 0.01em;
		align-self: flex-start;
	}

	.variant-bay .dock-plate,
	.variant-plate .dock-plate {
		align-self: stretch;
		display: flex;
		align-items: center;
		background: var(--bg-plate);
		color: var(--ink-secondary);
		border-bottom: 1.5px solid rgba(255, 255, 255, 0.2);
		transition:
			background 160ms var(--ease-snap),
			color 160ms var(--ease-snap);
	}

	.variant-bay .dock-plate.speaking,
	.variant-plate .dock-plate.speaking {
		background: #ffffff;
		color: #000000;
		border-bottom-color: #ffffff;
	}

	.dock-slots {
		flex: 1;
		min-width: 0;
		display: grid;
		grid-template-columns: repeat(var(--caster-slots, 1), minmax(0, 1fr));
		gap: 1px;
		background: rgba(255, 255, 255, 0.16);
	}

	.dock-caster {
		min-width: 0;
		height: 58px;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 6px 12px 6px 0;
		background: var(--bg-ground);
		color: var(--ink-muted);
		overflow: hidden;
		transition:
			background 160ms var(--ease-snap),
			color 160ms var(--ease-snap);
	}

	.variant-compact .dock-caster {
		height: 100%;
		padding: 4px 10px 4px 0;
		gap: 8px;
	}

	.dock-caster.speaking {
		background: var(--bg-elevated);
		color: #ffffff;
	}

	.dock-caster.no-voice {
		color: #ffffff;
	}

	.speak-bar {
		width: 4px;
		align-self: stretch;
		background: rgba(255, 255, 255, 0.14);
		flex-shrink: 0;
		transition: background 160ms var(--ease-snap);
	}

	.dock-caster.speaking .speak-bar {
		background: #ffffff;
	}

	.dock-caster.no-voice .speak-bar {
		background: rgba(255, 255, 255, 0.42);
	}

	.dock-pfp {
		width: 42px;
		height: 42px;
		flex-shrink: 0;
		object-fit: cover;
		display: block;
		border: 1.5px solid rgba(255, 255, 255, 0.2);
		filter: grayscale(100%) brightness(0.48) contrast(0.95);
		transition:
			filter 160ms var(--ease-snap),
			border-color 160ms var(--ease-snap);
	}

	.variant-compact .dock-pfp {
		width: 38px;
		height: 38px;
	}

	.dock-caster.speaking .dock-pfp,
	.dock-caster.no-voice .dock-pfp {
		border-color: #ffffff;
		filter: grayscale(0%) brightness(1) contrast(1);
	}

	.dock-meta {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.dock-name {
		flex: 1;
		min-width: 0;
		font-size: 14px;
		font-weight: 700;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		letter-spacing: -0.01em;
	}

	.casters-dock.is-single .dock-name {
		font-size: 16px;
	}

	.variant-compact .dock-name {
		font-size: 13px;
	}

	.mute-tag {
		flex-shrink: 0;
		font-size: 10px;
		font-weight: 700;
		padding: 2px 6px;
		background: var(--accent-ban);
		color: #ffffff;
		line-height: 1.1;
	}

	:global(.stage-root[data-theme='winter']) .winter-dock-snow {
		display: block;
	}
</style>
