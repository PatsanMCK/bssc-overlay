<script lang="ts">
	import { getCornerCasters, resolveCornerLayout } from '$lib/casters';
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

	const cornerCasters = $derived(getCornerCasters(live, settings));
	const voiceActive = $derived(live.status === 'voice_connected');
	const visible = $derived(
		Boolean(settings.cornerEnabled) &&
			scene !== 'casters' &&
			Array.isArray(settings.cornerScenes) &&
			settings.cornerScenes.includes(scene) &&
			cornerCasters.length > 0
	);

	const layout = $derived(resolveCornerLayout(settings, scene));
	const alignMode = $derived(
		layout.position.endsWith('-center')
			? 'center'
			: layout.position.endsWith('-right')
				? 'right'
				: 'left'
	);

	const positionStyle = $derived.by(() => {
		const isTop = layout.position.startsWith('top-');
		const vProp = isTop ? `top: ${layout.offsetY}px;` : `bottom: ${layout.offsetY}px;`;
		let hProp = '';
		if (alignMode === 'center') {
			hProp = `left: 50%; transform: translateX(calc(-50% + ${layout.offsetX}px));`;
		} else if (alignMode === 'right') {
			hProp = `right: ${layout.offsetX}px;`;
		} else {
			hProp = `left: ${layout.offsetX}px;`;
		}
		return `${vProp} ${hProp}`;
	});
</script>

{#if visible}
	<aside
		class="casters-corner"
		class:align-center={alignMode === 'center'}
		class:align-right={alignMode === 'right'}
		style={positionStyle}
		aria-label="Casters"
	>
		<div class="corner-tag display">CASTERS</div>
		<div class="corner-list">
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
		display: flex;
		align-items: stretch;
		gap: 8px;
	}

	.corner-caster {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 5px 14px 5px 0;
		background: #050505;
		border: 1.5px solid rgba(255, 255, 255, 0.18);
		color: rgba(255, 255, 255, 0.42);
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
		font-size: 13px;
		font-weight: 800;
		max-width: 155px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		letter-spacing: -0.01em;
	}

	@media (prefers-reduced-motion: reduce) {
		.corner-caster,
		.speak-edge,
		.corner-pfp {
			transition: none;
		}
	}
</style>
