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
		<div class="dock-plate display" class:speaking={anySpeaking}>
			{slotCount === 1 ? 'Caster' : 'Casters'}
		</div>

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
		width: 100%;
		min-width: 0;
		background: #000000;
		border: 2px solid rgba(255, 255, 255, 0.34);
		display: flex;
		flex-direction: column;
		overflow: hidden;
		transition: border-color 160ms var(--ease-snap);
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
		background: #0b0b0b;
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

	.variant-compact .dock-plate {
		align-self: stretch;
		display: flex;
		align-items: center;
		padding: 0 12px;
		background: #0b0b0b;
		color: var(--ink-secondary);
		border-right: 1.5px solid rgba(255, 255, 255, 0.24);
		flex-shrink: 0;
		transition:
			background 160ms var(--ease-snap),
			color 160ms var(--ease-snap);
	}

	.variant-compact .dock-plate.speaking {
		background: #ffffff;
		color: #000000;
		border-right-color: #ffffff;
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
		background: #000000;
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
		background: #141414;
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
		font-weight: 800;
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
</style>
