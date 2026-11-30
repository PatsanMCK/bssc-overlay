<script lang="ts">
	import { getCornerCasters, resolveCornerLayout } from '$lib/casters';
	import { getCornerAlignMode, getCornerPositionStyle } from '$lib/cornerLayout';
	import type { CastersOverlaySettings, DiscordCastersLive, SceneId } from '$lib/types';

	let {
		settings,
		live,
		scene
	}: {
		settings: CastersOverlaySettings;
		live: DiscordCastersLive;
		scene: SceneId;
	} = $props();

	const cornerCasters = $derived(getCornerCasters(live, settings).slice(0, 2));
	const voiceActive = $derived(live.status === 'voice_connected');
	const visible = $derived(
		Boolean(settings.cornerEnabled) &&
			scene !== 'casters' &&
			Array.isArray(settings.cornerScenes) &&
			settings.cornerScenes.includes(scene) &&
			cornerCasters.length > 0
	);

	const layout = $derived(resolveCornerLayout(settings, scene));
	const alignMode = $derived(getCornerAlignMode(layout.position));
	const positionStyle = $derived(getCornerPositionStyle(layout));
	const slotCount = $derived(cornerCasters.length >= 2 ? 2 : 1);
</script>

{#if visible}
	<aside
		class="casters-corner"
		class:align-center={alignMode === 'center'}
		class:align-right={alignMode === 'right'}
		class:is-single={slotCount === 1}
		style={positionStyle}
		aria-label="Casters"
	>
		<div class="corner-tag display">{slotCount === 1 ? 'CASTER' : 'CASTERS'}</div>
		<div class="corner-list" style:--caster-slots={slotCount}>
			{#each cornerCasters as member (member.id)}
				<div class="corner-caster" class:speaking={member.speaking} class:no-voice={!voiceActive}>
					<span class="speak-edge"></span>
					<img src={member.avatarUrl || '/saba-mark-white.png'} alt={member.displayName} class="corner-pfp" />
					<span class="corner-name display">{member.displayName}</span>
				</div>
			{/each}
		</div>
	</aside>
{/if}

<style>
	.casters-corner {
		position: absolute;
		z-index: 45;
		width: 360px;
		display: flex;
		flex-direction: column;
		gap: 5px;
		pointer-events: none;
	}

	.corner-tag {
		align-self: flex-start;
		background: #ffffff;
		color: #000000;
		font-size: 9px;
		font-weight: 900;
		letter-spacing: 0.08em;
		padding: 2px 7px;
		line-height: 1.3;
	}

	.casters-corner.align-center .corner-tag {
		align-self: center;
	}

	.casters-corner.align-right .corner-tag {
		align-self: flex-end;
	}

	.corner-list {
		width: 360px;
		display: grid;
		grid-template-columns: repeat(var(--caster-slots, 1), minmax(0, 1fr));
		gap: 6px;
	}

	.corner-caster {
		min-width: 0;
		height: 52px;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 5px 12px 5px 0;
		background: #050505;
		border: 1.5px solid rgba(255, 255, 255, 0.18);
		color: var(--ink-muted);
		overflow: hidden;
		transition:
			background 160ms var(--ease-snap),
			border-color 160ms var(--ease-snap),
			color 160ms var(--ease-snap);
	}

	.corner-caster.speaking {
		background: #121212;
		border-color: #ffffff;
		color: #ffffff;
	}

	.speak-edge {
		width: 4px;
		align-self: stretch;
		background: rgba(255, 255, 255, 0.18);
		transition: background 160ms var(--ease-snap);
	}

	.corner-caster.speaking .speak-edge {
		background: #ffffff;
	}

	.corner-pfp {
		width: 40px;
		height: 40px;
		flex-shrink: 0;
		object-fit: cover;
		display: block;
		border: 1px solid rgba(255, 255, 255, 0.18);
		filter: grayscale(100%) brightness(0.45) contrast(0.95);
		transition:
			filter 160ms var(--ease-snap),
			border-color 160ms var(--ease-snap);
	}

	.corner-caster.speaking .corner-pfp,
	.corner-caster.no-voice .corner-pfp {
		border-color: #ffffff;
		filter: grayscale(0%) brightness(1) contrast(1);
	}

	.corner-caster.no-voice {
		border-color: rgba(255, 255, 255, 0.55);
		color: #ffffff;
	}

	.corner-name {
		flex: 1;
		min-width: 0;
		font-size: 13px;
		font-weight: 800;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		letter-spacing: -0.01em;
	}

	.casters-corner.is-single .corner-name {
		font-size: 15px;
	}
</style>
