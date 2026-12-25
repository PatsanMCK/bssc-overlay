<script lang="ts">
	import { untrack } from 'svelte';
	import { shouldShowCastersDock } from '$lib/casters';
	import { createEventTrigger } from '$lib/client/eventTrigger.svelte';
	import { formatActionVerb, getCurrentStep, getEffectiveSteps } from '$lib/draftFlows';
	import { formatAcc, formatDifficulty, formatDuration } from '$lib/format';
	import { getPoolTier, showProtectCorners } from '$lib/overlayLogic';
	import type {
		DiscordCastersLive,
		DraftActionType,
		OverlayState,
		PlayerSlot,
		PoolMap
	} from '$lib/types';
	import CastersDock from './CastersDock.svelte';
	import MatchHeader from './MatchHeader.svelte';
	import OverlayEventModal from './OverlayEventModal.svelte';

	let {
		state: overlay,
		castersLive,
		synced = true
	}: { state: OverlayState; castersLive?: DiscordCastersLive; synced?: boolean } = $props();

	interface DraftAnnouncement {
		seq: number;
		kind: 'pick' | 'ban' | 'protect' | 'tb';
		by: PlayerSlot | null;
		map: PoolMap;
		pickOrder: number | null;
		actorName: string;
		actorAvatar: string | null;
	}

	const showCasters = $derived(shouldShowCastersDock(castersLive, overlay.casters, 'picksbans'));

	let announcement = $state<DraftAnnouncement | null>(null);
	let announcementPhase = $state<'entering' | 'exiting'>('entering');
	let justUpdatedMapId = $state<string | null>(null);

	createEventTrigger({
		getEvent: () => overlay.lastDraftEvent,
		getSynced: () => synced,
		onClear: () => {
			announcement = null;
			justUpdatedMapId = null;
		},
		onTrigger: (ev, schedule) => {
			if (ev.kind === 'clear') {
				announcement = null;
				justUpdatedMapId = null;
				return;
			}
			const kind = ev.kind;
			const nextAnnouncement = untrack((): DraftAnnouncement | null => {
				const map = overlay.maps.find((m) => m.id === ev.mapId);
				if (!map) return null;
				const actor = playerFor(ev.by);
				return {
					seq: ev.seq,
					kind,
					by: ev.by,
					map: { ...map, modifiers: [...(map.modifiers ?? [])] },
					pickOrder: map.pickOrder,
					actorName: actor ? actor.name : 'Tiebreaker',
					actorAvatar: actor?.avatarUrl ?? null
				};
			});

			justUpdatedMapId = ev.mapId;
			schedule(() => {
				if (justUpdatedMapId === ev.mapId) justUpdatedMapId = null;
			}, 1200);

			if (!nextAnnouncement) return;
			announcement = nextAnnouncement;
			announcementPhase = 'entering';
			schedule(() => {
				announcementPhase = 'exiting';
			}, 2560);
			schedule(() => {
				announcement = null;
			}, 2800);
		}
	});

	function playerFor(slot: PlayerSlot | null) {
		if (slot === 'p1') return overlay.p1;
		if (slot === 'p2') return overlay.p2;
		return null;
	}

	const flowSteps = $derived(getEffectiveSteps(overlay.draftFlow));
	const currentStep = $derived(getCurrentStep(overlay.draftFlow));
	const isDraftComplete = $derived(
		flowSteps.length > 0 && overlay.draftFlow.currentStepIndex >= flowSteps.length
	);
	const isAwaitingMapPlay = $derived(Boolean(overlay.draftFlow.awaitingMapPlay));

	const turnInfo = $derived.by(() => {
		if (!currentStep) return null;
		const actor = playerFor(currentStep.actor);
		return {
			slot: currentStep.actor,
			action: currentStep.action,
			playerName: actor
				? actor.name
				: currentStep.action === 'tiebreaker'
					? 'Decider'
					: 'Next Player',
			actionLabel: formatActionVerb(currentStep.action)
		};
	});

	function stepShortLabel(action: DraftActionType, actor: PlayerSlot | null) {
		if (action === 'tiebreaker') return 'TB';
		const prefix = actor === 'p1' ? 'P1' : actor === 'p2' ? 'P2' : 'TBD';
		const tag = action === 'protect' ? 'PROT' : action === 'ban' ? 'BAN' : 'PICK';
		return `${prefix} ${tag}`;
	}

	// Dynamic card density tier based on map pool count
	const poolTier = $derived(getPoolTier(overlay.maps.length));
</script>

<section class="picksbans-scene">
	<MatchHeader
		p1={overlay.p1}
		p2={overlay.p2}
		roundName={overlay.roundName}
		bestOf={overlay.bestOf}
		tournamentShort={overlay.tournamentShort}
		subtitle="Map Pool Draft"
	/>

	<!-- Draft Control & Turn Banner -->
	<div class="draft-strip">
		<div class="turn-center">
			{#if !isAwaitingMapPlay}
				{#if turnInfo}
					{#key overlay.draftFlow.currentStepIndex}
						<div class="turn-banner {turnInfo.slot ?? 'tb'} {turnInfo.action}">
							<span class="turn-edge"></span>
							{#if turnInfo.action === 'tiebreaker'}
								<span class="turn-player display">Select Tiebreaker</span>
								<span class="turn-verb">TB</span>
							{:else}
								<span class="turn-player display">{turnInfo.playerName}</span>
								<span class="turn-verb">{turnInfo.actionLabel}</span>
							{/if}
						</div>
					{/key}
				{:else if isDraftComplete}
					<div class="turn-complete display">Draft Complete</div>
				{:else}
					<div class="turn-idle display">Draft Overview</div>
				{/if}
			{/if}
		</div>
	</div>

	<!-- Map Pool Grid -->
	<div
		class="pool-stage tier-{poolTier}"
		class:has-casters={showCasters}
		class:no-flow={flowSteps.length === 0}
		class:overflow-pool={overlay.maps.length > 16}
	>
		{#each overlay.maps as map, idx (map.id)}
			{@const actor = playerFor(map.actionedBy)}
			{@const protector = playerFor(map.protectedBy)}
			{@const winnerPlayer = playerFor(map.winner)}
			{@const justUpdated = justUpdatedMapId === map.id}

			{@const hasStatus = Boolean(
				protector ||
					(map.status === 'picked' && actor) ||
					(map.status === 'banned' && actor) ||
					map.status === 'tiebreaker' ||
					winnerPlayer
			)}

			<article
				class="map-card"
				class:picked={map.status === 'picked'}
				class:banned={map.status === 'banned'}
				class:tiebreaker={map.status === 'tiebreaker'}
				class:protected={map.protectedBy !== null}
				class:has-status={hasStatus}
				class:p1-actor={map.actionedBy === 'p1'}
				class:p2-actor={map.actionedBy === 'p2'}
				class:p1-winner={map.winner === 'p1'}
				class:p2-winner={map.winner === 'p2'}
				class:just-hit={justUpdated}
				style="--stagger: {idx * 65}ms"
			>
				<!-- Protected Gold Corner Brackets -->
				{#if showProtectCorners(map)}
					<div class="protect-corner tl"></div>
					<div class="protect-corner br"></div>
				{/if}

				<!-- Cover Art -->
				<div class="cover-box">
					{#if map.coverUrl}
						<img src={map.coverUrl} alt={map.songName} />
					{/if}

					{#if map.status === 'banned'}
						<div class="ban-hatch"></div>
					{/if}

					{#if map.status === 'picked' && map.pickOrder}
						<div class="order-stamp display tabular">#{map.pickOrder}</div>
					{:else if map.status === 'tiebreaker'}
						<div class="order-stamp display">TB</div>
					{/if}

					{#if map.modifiers && map.modifiers.length > 0}
						<div class="cover-bottom-tags">
							<div class="mod-tag tabular">{map.modifiers.join(' + ')}</div>
						</div>
					{/if}
				</div>

				<!-- Card Body -->
				<div class="card-body">
					<div class="card-head">
						<div class="card-top">
							<h2 class="song-name display">{map.songName}</h2>
							<div class="key-pill tabular">!bsr {map.key}</div>
						</div>
						<div class="song-artist">
							{map.songAuthorName}
							{#if map.songSubName}
								<span class="subname">{map.songSubName}</span>
							{/if}
						</div>
						<div class="mapper-line">
							<span>Mapped by <strong>{map.levelAuthorName}</strong></span>
						</div>
						<div class="card-tags">
							<span class="diff-tag">{formatDifficulty(map.difficulty)}</span>
						</div>
					</div>

					<div class="card-footer">
						<div class="telemetry-grid tabular">
							<div class="tel-cell">
								<span class="tel-lbl">BPM</span>
								<span class="tel-val">{Math.round(Number(map.bpm) || 0)}</span>
							</div>
							<div class="tel-cell">
								<span class="tel-lbl">NPS</span>
								<span class="tel-val">{formatAcc(map.nps)}</span>
							</div>
							<div class="tel-cell">
								<span class="tel-lbl">LEN</span>
								<span class="tel-val">{formatDuration(map.duration)}</span>
							</div>
						</div>

						<!-- Status Footer (Protect / Pick / Ban / Winner) -->
						{#if hasStatus}
							{@const badgeCount =
								(protector ? 1 : 0) +
								((map.status === 'picked' && actor) || (map.status === 'banned' && actor) || map.status === 'tiebreaker' ? 1 : 0) +
								(winnerPlayer ? 1 : 0)}
							{@const compactBadges = badgeCount > 1}
							<div class="status-row" class:multi-badge={compactBadges}>
								{#if protector}
									<div
										class="badge protect-badge {map.protectedBy}"
										aria-label="Protected by {protector.name}"
									>
										<svg class="shield-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
											<path d="M8 1L2 3.5V8c0 3.7 2.6 6.5 6 7.5 3.4-1 6-3.8 6-7.5V3.5L8 1z" />
										</svg>
										{#if !compactBadges}<span>Protect</span>{/if}
										{#if protector.avatarUrl}
											<img src={protector.avatarUrl} alt={protector.name} class="badge-pfp" />
										{/if}
									</div>
								{/if}

								{#if map.status === 'picked' && actor}
									<div
										class="badge pick-badge {map.actionedBy}"
										aria-label="Picked by {actor.name}"
									>
										<span>Pick</span>
										{#if actor.avatarUrl}
											<img src={actor.avatarUrl} alt={actor.name} class="badge-pfp" />
										{/if}
									</div>
								{:else if map.status === 'banned' && actor}
									<div
										class="badge ban-badge {map.actionedBy}"
										aria-label="Banned by {actor.name}"
									>
										<span>Ban</span>
										{#if actor.avatarUrl}
											<img src={actor.avatarUrl} alt={actor.name} class="badge-pfp" />
										{/if}
									</div>
								{:else if map.status === 'tiebreaker'}
									<div class="badge tb-badge">
										<span>{compactBadges ? 'TB' : 'Tiebreaker'}</span>
									</div>
								{/if}

								{#if winnerPlayer}
									<div
										class="badge winner-badge {map.winner}"
										aria-label="Won by {winnerPlayer.name}"
									>
										<span>Won</span>
										{#if winnerPlayer.avatarUrl}
											<img src={winnerPlayer.avatarUrl} alt={winnerPlayer.name} class="badge-pfp" />
										{/if}
									</div>
								{/if}
							</div>
						{/if}
					</div>
				</div>
			</article>
		{/each}

		{#if showCasters}
			<div class="pool-casters-float" class:no-flow={flowSteps.length === 0}>
				<CastersDock settings={overlay.casters} live={castersLive} scene="picksbans" variant="compact" />
			</div>
		{/if}
	</div>

	<!-- Bottom Match Flow Timeline -->
	{#if flowSteps.length > 0}
		<footer class="flow-bar">
			<div class="flow-meta tabular">
				<span class="flow-step-count display">
					{#if isDraftComplete}
						{flowSteps.length}/{flowSteps.length}
					{:else if isAwaitingMapPlay}
						{Math.min(overlay.draftFlow.currentStepIndex, flowSteps.length)}/{flowSteps.length}
					{:else}
						{overlay.draftFlow.currentStepIndex + 1}/{flowSteps.length}
					{/if}
				</span>
			</div>
			<div class="flow-track">
				{#each flowSteps as step, idx}
					{@const isDone = idx < overlay.draftFlow.currentStepIndex}
					{@const isActive = !isAwaitingMapPlay && idx === overlay.draftFlow.currentStepIndex}
					<div
						class="flow-node {step.action} {step.actor ?? 'tb'}"
						class:done={isDone}
						class:active={isActive}
					>
						<span class="node-edge"></span>
						<span class="node-label display">{stepShortLabel(step.action, step.actor)}</span>
					</div>
				{/each}
			</div>
		</footer>
	{/if}

	<!-- Turn Result Announcement Overlay -->
	{#if announcement}
		{#key announcement.seq}
			<OverlayEventModal
				zIndex={60}
				width={980}
				exiting={announcementPhase === 'exiting'}
				extraClass="turn-announce-backdrop"
			>
				<div class="turn-announce-card {announcement.kind} {announcement.by ?? 'tb'}">
					<!-- Top Action Banner -->
					<div class="ta-banner">
						<div class="ta-actor">
							{#if announcement.kind !== 'tb' && announcement.actorAvatar}
								<img src={announcement.actorAvatar} alt="" class="ta-avatar" />
							{/if}
							<span class="ta-actor-name display">
								{announcement.kind === 'tb' ? 'Tiebreaker Decider' : announcement.actorName}
							</span>
						</div>
						<div class="ta-action-pill display">
							{#if announcement.kind === 'protect'}
								<svg class="ta-shield" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
									<path d="M8 1L2 3.5V8c0 3.7 2.6 6.5 6 7.5 3.4-1 6-3.8 6-7.5V3.5L8 1z" />
								</svg>
								<span>Protected</span>
							{:else if announcement.kind === 'ban'}
								<span>Banned</span>
							{:else if announcement.kind === 'pick'}
								<span>{announcement.pickOrder ? `Pick #${announcement.pickOrder}` : 'Picked'}</span>
							{:else}
								<span>Decider Map</span>
							{/if}
						</div>
					</div>

					<!-- Main Content -->
					<div class="ta-body">
						<div class="ta-side-edge {announcement.by ?? 'tb'}"></div>
						<div class="ta-cover">
							{#if announcement.map.coverUrl}
								<img src={announcement.map.coverUrl} alt={announcement.map.songName} />
							{/if}
							{#if announcement.kind === 'protect'}
								<div class="ta-protect-corner tl"></div>
								<div class="ta-protect-corner br"></div>
							{:else if announcement.kind === 'ban'}
								<div class="ta-ban-slash"></div>
							{/if}
						</div>
						<div class="ta-info">
							<h2 class="ta-title display">{announcement.map.songName}</h2>
							<div class="ta-sub">
								<span>{announcement.map.songAuthorName}</span>
								<span class="ta-sep">/</span>
								<span>Mapped by <strong>{announcement.map.levelAuthorName}</strong></span>
							</div>
							<div class="ta-pills tabular">
								<span class="ta-pill diff">{formatDifficulty(announcement.map.difficulty)}</span>
								{#if announcement.map.modifiers && announcement.map.modifiers.length > 0}
									<span class="ta-pill mod">{announcement.map.modifiers.join(' + ')}</span>
								{/if}
								<span class="ta-pill key">!bsr {announcement.map.key}</span>
							</div>
						</div>
					</div>

					<!-- Bottom Hold Timer Bar -->
					<div class="ta-timer">
						<div class="ta-timer-fill"></div>
					</div>
				</div>
			</OverlayEventModal>
		{/key}
	{/if}
</section>

<style>
	.picksbans-scene {
		width: 1920px;
		height: 1080px;
		background: var(--bg-ground);
		color: var(--ink-primary);
		display: flex;
		flex-direction: column;
		overflow: hidden;
		position: relative;
	}

	/* === DRAFT STRIP === */
	.draft-strip {
		height: 82px;
		padding: 0 48px;
		border-bottom: 1.5px solid var(--line-mid);
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--bg-ground);
	}

	.turn-center {
		display: flex;
		justify-content: center;
	}

	.turn-banner {
		display: flex;
		align-items: center;
		gap: 14px;
		background: #ffffff;
		color: #000000;
		padding: 0 24px 0 0;
		height: 44px;
		font-size: 16px;
		font-weight: 700;
		animation: turnPop 360ms var(--ease-snap) both;
	}

	.turn-edge {
		width: 10px;
		height: 100%;
		background: #000000;
	}

	.turn-banner.p1 .turn-edge {
		background: var(--accent-p1);
	}

	.turn-banner.p2 .turn-edge {
		background: var(--accent-p2);
	}

	.turn-player {
		font-size: 16px;
		font-weight: 900;
	}

	.turn-verb {
		font-size: 15px;
		font-weight: 700;
		padding: 4px 10px;
		color: #ffffff;
		background: #000000;
	}

	.turn-banner.protect .turn-verb {
		background: var(--accent-protect);
		color: #000000;
	}

	.turn-banner.pick .turn-verb {
		background: var(--accent-pick);
		color: #ffffff;
	}

	.turn-banner.ban .turn-verb {
		background: var(--accent-ban);
		color: #ffffff;
	}

	.turn-complete {
		font-size: 16px;
		font-weight: 900;
		color: #000000;
		background: #ffffff;
		padding: 10px 24px;
		letter-spacing: 0.04em;
	}

	.turn-idle {
		font-size: 16px;
		font-weight: 700;
		color: var(--ink-secondary);
		letter-spacing: 0.04em;
	}

	/* === FLOATING CASTER DOCK (snow falls around it) === */
	.pool-casters-float {
		position: absolute;
		left: 48px;
		bottom: 86px;
		width: 440px;
		z-index: 20;
	}

	.pool-casters-float.no-flow {
		bottom: 20px;
	}

	/* === MAP POOL STAGE (Dynamic Pool-Size Tiers) === */
	.pool-stage {
		--card-w: 590px;
		--card-h: 208px;
		--cover-w: 208px;
		--stage-gap: 24px;
		--body-pad-y: 14px;
		--body-pad-x: 18px;
		--title-fs: 22px;
		--artist-fs: 15.5px;
		--mapper-fs: 14px;
		--key-fs: 12.5px;
		--tel-pad-y: 8px;
		--tel-pad-x: 9px;
		--tel-lbl-fs: 10px;
		--tel-val-fs: 16.5px;
		--tel-val-status-fs: 14px;

		flex: 1;
		min-height: 0;
		width: 100%;
		padding: 20px 48px;
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		align-content: center;
		align-items: center;
		gap: var(--stage-gap);
	}

	/* 1–4 maps: large 2-col editorial cards */
	.pool-stage.tier-lg {
		--card-w: 860px;
		--card-h: 238px;
		--cover-w: 238px;
		--stage-gap: 28px;
		--body-pad-y: 18px;
		--body-pad-x: 24px;
		--title-fs: 27px;
		--artist-fs: 18.5px;
		--mapper-fs: 15.5px;
		--key-fs: 14px;
		--tel-pad-y: 10px;
		--tel-pad-x: 12px;
		--tel-lbl-fs: 11px;
		--tel-val-fs: 19.5px;
		--tel-val-status-fs: 16px;
	}

	/* 7–9 maps: 3-col cards (fits 3 rows comfortably in 772px) */
	.pool-stage.tier-sm {
		--card-w: 588px;
		--card-h: 196px;
		--cover-w: 196px;
		--stage-gap: 18px;
		--body-pad-y: 12px;
		--body-pad-x: 16px;
		--title-fs: 20px;
		--artist-fs: 14.5px;
		--mapper-fs: 13px;
		--key-fs: 12px;
		--tel-pad-y: 7px;
		--tel-pad-x: 8px;
		--tel-lbl-fs: 9.5px;
		--tel-val-fs: 15px;
		--tel-val-status-fs: 13.5px;
	}

	/* 10+ maps: 4-col cards (fits up to 4 rows of 4 = 16 maps centered in 1920x1080) */
	.pool-stage.tier-xs {
		--card-w: 440px;
		--card-h: 178px;
		--cover-w: 178px;
		--stage-gap: 14px;
		--body-pad-y: 10px;
		--body-pad-x: 12px;
		--title-fs: 16.5px;
		--artist-fs: 13px;
		--mapper-fs: 12px;
		--key-fs: 11px;
		--tel-pad-y: 6px;
		--tel-pad-x: 8px;
		--tel-lbl-fs: 9px;
		--tel-val-fs: 14px;
		--tel-val-status-fs: 12.5px;
	}

	.pool-stage.has-casters.tier-xs {
		--card-h: 164px;
		--cover-w: 164px;
		--stage-gap: 12px;
		padding-bottom: 92px;
	}

	.pool-stage.has-casters.tier-sm.no-flow {
		padding-bottom: 84px;
	}

	.pool-stage.overflow-pool {
		--card-w: 356px;
		--card-h: 146px;
		--cover-w: 146px;
		--stage-gap: 10px;
		--body-pad-y: 8px;
		--body-pad-x: 10px;
		--title-fs: 15px;
		--artist-fs: 12px;
		--mapper-fs: 11px;
		--key-fs: 10.5px;
		--tel-pad-y: 4px;
		--tel-pad-x: 6px;
		--tel-lbl-fs: 8.5px;
		--tel-val-fs: 13px;
		--tel-val-status-fs: 11.5px;
		padding: 14px 48px;
		align-content: flex-start;
		overflow-y: auto;
	}

	.pool-stage.overflow-pool.has-casters {
		padding-bottom: 92px;
	}

	/* === BOTTOM FLOW TIMELINE === */
	.flow-bar {
		height: 66px;
		padding: 0 48px;
		border-top: 2px solid var(--line-strong);
		background: var(--bg-ground);
		display: flex;
		align-items: center;
		gap: 20px;
	}

	.flow-meta {
		flex-shrink: 0;
	}

	.flow-step-count {
		font-size: 16px;
		font-weight: 900;
		background: #ffffff;
		color: #000000;
		padding: 7px 14px;
		display: inline-block;
	}

	.flow-track {
		flex: 1;
		display: flex;
		align-items: stretch;
		gap: 8px;
		height: 38px;
	}

	.flow-node {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		position: relative;
		border: 1.5px solid rgba(255, 255, 255, 0.22);
		background: var(--bg-plate);
		color: var(--ink-muted);
		overflow: hidden;
		transition:
			background 220ms var(--ease-snap),
			border-color 220ms var(--ease-snap),
			color 220ms var(--ease-snap),
			transform 220ms var(--ease-snap);
	}

	.node-edge {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		height: 3px;
		background: transparent;
	}

	.flow-node.p1 .node-edge {
		background: var(--accent-p1);
		opacity: 0.45;
	}

	.flow-node.p2 .node-edge {
		background: var(--accent-p2);
		opacity: 0.45;
	}

	.flow-node.tb .node-edge {
		background: rgba(255, 255, 255, 0.5);
	}

	.node-label {
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.03em;
		white-space: nowrap;
	}

	.flow-node.done {
		background: var(--bg-elevated);
		border-color: rgba(255, 255, 255, 0.32);
		color: rgba(255, 255, 255, 0.48);
		text-decoration: line-through;
	}

	.flow-node.active {
		background: #ffffff;
		color: #000000;
		border: 2px solid #ffffff;
		transform: translateY(-2px);
	}

	.flow-node.active .node-edge {
		height: 5px;
		opacity: 1;
	}

	.flow-node.active.protect {
		border-color: var(--accent-protect);
	}

	.flow-node.active.ban {
		border-color: var(--accent-ban);
	}

	.flow-node.active.pick {
		border-color: var(--accent-pick);
	}

	.map-card {
		flex: 0 0 auto;
		width: var(--card-w);
		height: var(--card-h);
		background: var(--bg-plate);
		border: 2px solid rgba(255, 255, 255, 0.34);
		display: grid;
		grid-template-columns: var(--cover-w) 1fr;
		position: relative;
		overflow: hidden;
		animation: cardEnter 480ms var(--ease-snap) both;
		animation-delay: var(--stagger, 0ms);
		transition:
			border-color 260ms var(--ease-snap),
			box-shadow 260ms var(--ease-snap),
			transform 260ms var(--ease-snap),
			opacity 260ms var(--ease-snap),
			background 260ms var(--ease-snap);
	}

	/* States */
	.map-card.protected {
		border-color: var(--accent-protect);
	}

	.map-card.picked {
		background: var(--bg-elevated);
		border: 3px solid #ffffff;
		box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25);
	}

	.map-card.picked.p1-actor {
		box-shadow: inset 0 -6px 0 var(--accent-p1);
	}

	.map-card.picked.p2-actor {
		box-shadow: inset 0 -6px 0 var(--accent-p2);
	}

	.map-card.tiebreaker {
		border: 3px solid #ffffff;
		background: var(--bg-elevated);
	}

	.map-card.banned {
		background: var(--bg-ground);
		border-color: rgba(184, 50, 50, 0.55);
	}

	.map-card.p1-winner,
	.map-card.picked.p1-winner {
		border: 3px solid var(--accent-p1);
		box-shadow: inset 0 -6px 0 var(--accent-p1);
	}

	.map-card.p2-winner,
	.map-card.picked.p2-winner {
		border: 3px solid var(--accent-p2);
		box-shadow: inset 0 -6px 0 var(--accent-p2);
	}

	.map-card.banned .cover-box img {
		filter: grayscale(100%) contrast(1.08) brightness(0.5);
	}

	.map-card.banned .song-name {
		color: var(--ink-secondary);
	}

	.map-card.banned .song-artist,
	.map-card.banned .tel-val {
		color: var(--ink-muted);
	}

	.map-card.just-hit {
		animation: cardStamp 420ms var(--ease-slam);
	}

	.protect-corner {
		position: absolute;
		width: 18px;
		height: 18px;
		z-index: 6;
		pointer-events: none;
	}

	.protect-corner.tl {
		top: 0;
		left: 0;
		border-top: 4px solid var(--accent-protect);
		border-left: 4px solid var(--accent-protect);
	}

	.protect-corner.br {
		bottom: 0;
		right: 0;
		border-bottom: 4px solid var(--accent-protect);
		border-right: 4px solid var(--accent-protect);
	}

	/* Cover Art */
	.cover-box {
		position: relative;
		width: 100%;
		height: 100%;
		background: var(--bg-elevated);
		border-right: 2px solid rgba(255, 255, 255, 0.2);
		overflow: hidden;
	}

	.cover-box img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.ban-hatch {
		position: absolute;
		inset: 0;
		background: repeating-linear-gradient(
			-45deg,
			rgba(0, 0, 0, 0.55),
			rgba(0, 0, 0, 0.55) 8px,
			rgba(184, 50, 50, 0.22) 8px,
			rgba(184, 50, 50, 0.22) 16px
		);
	}

	.order-stamp {
		position: absolute;
		top: 10px;
		left: 10px;
		background: #ffffff;
		color: #000000;
		font-size: 22px;
		font-weight: 900;
		padding: 4px 12px;
		line-height: 1;
		border: 2px solid #000000;
	}

	.cover-bottom-tags {
		position: absolute;
		bottom: 10px;
		left: 10px;
		right: 10px;
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}

	.mod-tag {
		background: rgba(0, 0, 0, 0.88);
		color: var(--ink-primary);
		border: 1.5px solid var(--line-strong);
		padding: 3px 8px;
		font-size: 12px;
		font-weight: 800;
		letter-spacing: 0.03em;
	}

	/* Card Body */
	.card-body {
		padding: var(--body-pad-y) var(--body-pad-x);
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 8px;
		min-width: 0;
	}

	.map-card.has-status .card-body {
		gap: 4px;
	}

	.card-head {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.card-top {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 10px;
		min-width: 0;
	}

	.song-name {
		font-size: var(--title-fs);
		font-weight: 700;
		color: #ffffff;
		line-height: 1.15;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		min-width: 0;
		flex: 1;
	}

	.map-card.has-status .song-name {
		-webkit-line-clamp: 1;
		line-clamp: 1;
	}

	.song-artist {
		font-size: var(--artist-fs);
		font-weight: 500;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.subname {
		color: var(--ink-muted);
		margin-left: 4px;
	}

	.mapper-line {
		margin-top: 1px;
		font-size: var(--mapper-fs);
		color: var(--ink-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.mapper-line strong {
		color: var(--ink-secondary);
		font-weight: 600;
	}

	.card-tags {
		margin-top: 5px;
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.diff-tag {
		display: inline-flex;
		align-items: center;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border: 1px solid var(--bg-invert);
		padding: 3px 9px;
		font-size: var(--key-fs);
		font-weight: 700;
		line-height: 1.1;
		letter-spacing: 0.02em;
	}

	.map-card.has-status .card-tags {
		margin-top: 3px;
	}

	.map-card.has-status .diff-tag {
		padding: 2px 7px;
	}

	.key-pill {
		font-size: var(--key-fs);
		font-weight: 700;
		padding: 3px 8px;
		border: 1.5px solid rgba(255, 255, 255, 0.35);
		color: #ffffff;
		white-space: nowrap;
		flex-shrink: 0;
	}

	.card-footer {
		display: flex;
		flex-direction: column;
		gap: 7px;
		min-width: 0;
	}

	.map-card.has-status .card-footer {
		gap: 5px;
	}

	.telemetry-grid {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		border: 1px solid rgba(255, 255, 255, 0.18);
		background: var(--bg-ground);
	}

	.tel-cell {
		padding: var(--tel-pad-y) var(--tel-pad-x);
		display: flex;
		flex-direction: column;
		gap: 3px;
		border-right: 1px solid rgba(255, 255, 255, 0.14);
		min-width: 0;
	}

	.tel-cell:last-child {
		border-right: none;
	}

	.map-card.has-status .tel-cell {
		padding: 4px var(--tel-pad-x);
		gap: 1px;
	}

	.tel-lbl {
		font-size: var(--tel-lbl-fs);
		font-weight: 700;
		letter-spacing: 0.08em;
		color: var(--ink-muted);
		line-height: 1;
	}

	.tel-val {
		font-size: var(--tel-val-fs);
		font-weight: 700;
		color: #ffffff;
		line-height: 1.15;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.map-card.has-status .tel-val {
		font-size: var(--tel-val-status-fs);
	}

	/* Status Badges */
	.status-row {
		display: flex;
		flex-wrap: nowrap;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.badge {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 4px 9px;
		font-size: 12.5px;
		font-weight: 700;
		line-height: 1;
		flex-shrink: 0;
	}

	.badge span {
		white-space: nowrap;
	}

	.status-row.multi-badge .badge {
		padding: 4px 7px;
		font-size: 11.5px;
		gap: 5px;
	}

	.pool-stage.tier-xs .badge {
		padding: 3px 6px;
		font-size: 11.5px;
		gap: 5px;
	}

	.badge-pfp {
		width: 18px;
		height: 18px;
		object-fit: cover;
		border: 1px solid rgba(255, 255, 255, 0.6);
		flex-shrink: 0;
	}

	.pool-stage.tier-xs .badge-pfp {
		width: 17px;
		height: 17px;
	}

	.winner-badge .badge-pfp {
		border-color: rgba(0, 0, 0, 0.35);
	}

	.shield-icon {
		width: 13px;
		height: 13px;
		flex-shrink: 0;
	}

	.map-card.picked .card-body,
	.map-card.p1-winner .card-body,
	.map-card.p2-winner .card-body {
		padding-bottom: calc(var(--body-pad-y) + 6px);
	}

	.protect-badge {
		background: rgba(201, 151, 46, 0.18);
		border: 1.5px solid var(--accent-protect);
		color: var(--ink-protect);
	}

	.protect-badge.p1 {
		box-shadow: inset 4px 0 0 var(--accent-p1);
		padding-left: 10px;
	}

	.protect-badge.p2 {
		box-shadow: inset 4px 0 0 var(--accent-p2);
		padding-left: 10px;
	}

	.pick-badge {
		background: var(--accent-pick);
		color: #ffffff;
	}

	.pick-badge.p1 {
		box-shadow: inset 4px 0 0 var(--accent-p1);
		padding-left: 10px;
	}

	.pick-badge.p2 {
		box-shadow: inset 4px 0 0 var(--accent-p2);
		padding-left: 10px;
	}

	.ban-badge {
		background: var(--accent-ban);
		color: #ffffff;
	}

	.ban-badge.p1 {
		box-shadow: inset 4px 0 0 var(--accent-p1);
		padding-left: 10px;
	}

	.ban-badge.p2 {
		box-shadow: inset 4px 0 0 var(--accent-p2);
		padding-left: 10px;
	}

	.tb-badge {
		background: #ffffff;
		color: #000000;
	}

	.winner-badge {
		background: #ffffff;
		color: #000000;
		border: 1.5px solid #ffffff;
	}

	.winner-badge.p1 {
		border-left: 5px solid var(--accent-p1);
	}

	.winner-badge.p2 {
		border-left: 5px solid var(--accent-p2);
	}

	@keyframes cardEnter {
		from {
			opacity: 0;
			transform: translateY(20px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes cardStamp {
		0% {
			transform: scale(1);
		}
		35% {
			transform: scale(1.03);
		}
		100% {
			transform: scale(1);
		}
	}

	@keyframes turnPop {
		from {
			opacity: 0;
			transform: translateY(-10px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	/* === TURN RESULT ANNOUNCEMENT === */
	:global(.turn-announce-backdrop .ov-modal-card) {
		animation: taCard 360ms cubic-bezier(0.16, 1, 0.3, 1) both;
	}

	:global(.turn-announce-backdrop.exiting .ov-modal-card) {
		animation: taCardOut 240ms ease-in forwards;
	}

	.turn-announce-card {
		width: 100%;
		position: relative;
		overflow: hidden;
	}

	.ta-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 16px 28px;
		color: #ffffff;
	}

	.turn-announce-card.protect .ta-banner {
		background: var(--accent-protect);
		color: #000000;
	}

	.turn-announce-card.ban .ta-banner {
		background: var(--accent-ban);
	}

	.turn-announce-card.pick .ta-banner {
		background: var(--accent-pick);
	}

	.turn-announce-card.tb .ta-banner {
		background: #ffffff;
		color: #000000;
	}

	.ta-actor {
		display: flex;
		align-items: center;
		gap: 14px;
		min-width: 0;
	}

	.ta-avatar {
		width: 38px;
		height: 38px;
		object-fit: cover;
		border: 2px solid currentColor;
		flex-shrink: 0;
	}

	.ta-actor-name {
		font-size: 26px;
		font-weight: 900;
		letter-spacing: 0.02em;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.ta-action-pill {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-size: 16px;
		font-weight: 900;
		letter-spacing: 0.08em;
		padding: 6px 14px;
		background: rgba(0, 0, 0, 0.25);
		border: 2px solid currentColor;
		flex-shrink: 0;
	}

	.turn-announce-card.tb .ta-action-pill,
	.turn-announce-card.protect .ta-action-pill {
		background: rgba(255, 255, 255, 0.22);
	}

	.ta-shield {
		width: 16px;
		height: 16px;
	}

	.ta-body {
		display: flex;
		align-items: center;
		gap: 28px;
		padding: 26px 32px 26px 0;
		background: var(--bg-plate);
		position: relative;
	}

	.ta-side-edge {
		width: 10px;
		align-self: stretch;
		flex-shrink: 0;
	}

	.ta-side-edge.p1 {
		background: var(--accent-p1);
	}

	.ta-side-edge.p2 {
		background: var(--accent-p2);
	}

	.ta-side-edge.tb {
		background: #ffffff;
	}

	.ta-cover {
		width: 190px;
		height: 190px;
		position: relative;
		flex-shrink: 0;
		border: 2px solid #ffffff;
		overflow: hidden;
		background: var(--bg-elevated);
	}

	.ta-cover img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.turn-announce-card.ban .ta-cover img {
		filter: grayscale(100%) brightness(0.45);
	}

	.ta-ban-slash {
		position: absolute;
		inset: 0;
		background: linear-gradient(
			to bottom right,
			transparent 46%,
			var(--accent-ban) 46%,
			var(--accent-ban) 54%,
			transparent 54%
		);
		animation: taSlash 360ms 120ms cubic-bezier(0.16, 1, 0.3, 1) both;
	}

	.ta-protect-corner {
		position: absolute;
		width: 30px;
		height: 30px;
		animation: taCornerSnap 340ms 120ms cubic-bezier(0.16, 1, 0.3, 1) both;
	}

	.ta-protect-corner.tl {
		top: 8px;
		left: 8px;
		border-top: 4px solid var(--accent-protect);
		border-left: 4px solid var(--accent-protect);
	}

	.ta-protect-corner.br {
		bottom: 8px;
		right: 8px;
		border-bottom: 4px solid var(--accent-protect);
		border-right: 4px solid var(--accent-protect);
	}

	.ta-info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.ta-title {
		font-size: 36px;
		font-weight: 900;
		line-height: 1.08;
		color: #ffffff;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.ta-sub {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 18px;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.ta-sub strong {
		color: #ffffff;
		font-weight: 600;
	}

	.ta-sep {
		color: var(--ink-muted);
	}

	.ta-pills {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		margin-top: 4px;
	}

	.ta-pill {
		font-size: 14px;
		font-weight: 700;
		padding: 6px 12px;
	}

	.ta-pill.diff {
		background: #ffffff;
		color: #000000;
	}

	.ta-pill.mod {
		border: 1.5px solid #ffffff;
		color: #ffffff;
	}

	.ta-pill.key {
		border: 1.5px solid rgba(255, 255, 255, 0.35);
		color: var(--ink-secondary);
	}

	.ta-timer {
		height: 4px;
		width: 100%;
		background: rgba(255, 255, 255, 0.16);
	}

	.ta-timer-fill {
		height: 100%;
		width: 100%;
		background: #ffffff;
		transform-origin: left center;
		animation: ovTimerDrain 2400ms 180ms linear forwards;
	}

	@keyframes taCard {
		from {
			opacity: 0;
			transform: scale(0.92) translateY(24px);
		}
		to {
			opacity: 1;
			transform: scale(1) translateY(0);
		}
	}

	@keyframes taCardOut {
		from {
			opacity: 1;
			transform: scale(1) translateY(0);
		}
		to {
			opacity: 0;
			transform: scale(0.97) translateY(-16px);
		}
	}

	@keyframes taSlash { from { opacity: 0; transform: scale(1.25); } to { opacity: 1; transform: scale(1); } }
	@keyframes taCornerSnap { from { opacity: 0; transform: scale(1.4); } to { opacity: 1; transform: scale(1); } }

	@media (prefers-reduced-motion: reduce) {
		.turn-banner,
		.map-card,
		:global(.turn-announce-backdrop),
		:global(.turn-announce-backdrop *) {
			animation: none !important;
			transition: none !important;
		}
	}
</style>
