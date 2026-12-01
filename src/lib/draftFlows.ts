import type { DraftActionType, DraftFlowPreset, DraftFlowState, DraftFlowStep, PlayerSlot, PoolMap } from './types';

function s(actor: PlayerSlot | null, action: DraftActionType): DraftFlowStep {
	return { actor, action };
}

export const DRAFT_FLOW_PRESETS: DraftFlowPreset[] = [
	{
		id: 'bo5-7maps',
		name: 'Bo5: 7 Maps (Protect / Ban / Pick / TB)',
		bestOf: 5,
		recommendedMaps: 7,
		description: 'P1/P2 Protect → P1/P2 Ban → P2/P1/P2/P1 Pick → Tiebreaker',
		steps: [
			s('p1', 'protect'),
			s('p2', 'protect'),
			s('p1', 'ban'),
			s('p2', 'ban'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s(null, 'tiebreaker')
		]
	},
	{
		id: 'bo5-5maps',
		name: 'Bo5: 5 Maps (Protect / Pick / TB)',
		bestOf: 5,
		recommendedMaps: 5,
		description: 'P1/P2 Protect → P2/P1/P2/P1 Pick → Tiebreaker (fits 5-map pools)',
		steps: [
			s('p1', 'protect'),
			s('p2', 'protect'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s(null, 'tiebreaker')
		]
	},
	{
		id: 'bo3-5maps',
		name: 'Bo3: 5 Maps (Ban / Pick / TB)',
		bestOf: 3,
		recommendedMaps: 5,
		description: 'P1/P2 Ban → P2/P1 Pick → Tiebreaker',
		steps: [
			s('p1', 'ban'),
			s('p2', 'ban'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s(null, 'tiebreaker')
		]
	},
	{
		id: 'bo7-9maps',
		name: 'Bo7: 9 Maps (Protect / Ban / 6 Picks / TB)',
		bestOf: 7,
		recommendedMaps: 9,
		description: 'P1/P2 Protect → P1/P2 Ban → 6 alternating Picks → Tiebreaker',
		steps: [
			s('p1', 'protect'),
			s('p2', 'protect'),
			s('p1', 'ban'),
			s('p2', 'ban'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s(null, 'tiebreaker')
		]
	},
	{
		id: 'bo7-11maps',
		name: 'Bo7: 11 Maps (Protect / 2× Ban / 6 Picks / TB)',
		bestOf: 7,
		recommendedMaps: 11,
		description: 'P1/P2 Protect → 4 Bans → 6 alternating Picks → Tiebreaker',
		steps: [
			s('p1', 'protect'),
			s('p2', 'protect'),
			s('p1', 'ban'),
			s('p2', 'ban'),
			s('p2', 'ban'),
			s('p1', 'ban'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s('p2', 'pick'),
			s('p1', 'pick'),
			s(null, 'tiebreaker')
		]
	}
];

export function flipSlot(slot: PlayerSlot | null, flipped: boolean): PlayerSlot | null {
	if (!slot || !flipped) return slot;
	return slot === 'p1' ? 'p2' : 'p1';
}

export function getEffectiveSteps(flow: DraftFlowState): DraftFlowStep[] {
	if (!flow.flipped) return flow.steps;
	return flow.steps.map((step) => ({
		action: step.action,
		actor: flipSlot(step.actor, true)
	}));
}

export function getCurrentStep(flow: DraftFlowState): DraftFlowStep | null {
	const steps = getEffectiveSteps(flow);
	if (flow.currentStepIndex < 0 || flow.currentStepIndex >= steps.length) {
		return null;
	}
	return steps[flow.currentStepIndex];
}

export function createDraftFlowFromPreset(
	presetId: string,
	flipped = false,
	autoTiebreaker = true
): DraftFlowState {
	const preset =
		DRAFT_FLOW_PRESETS.find((p) => p.id === presetId) ?? DRAFT_FLOW_PRESETS[0];
	return {
		presetId: preset.id,
		flowName: preset.name,
		steps: preset.steps.map((step) => ({ ...step })),
		currentStepIndex: 0,
		flipped,
		autoTiebreaker,
		history: [],
		awaitingMapPlay: false
	};
}

export function formatStepShort(step: DraftFlowStep, p1Name = 'P1', p2Name = 'P2'): string {
	if (step.action === 'tiebreaker') return 'TB';
	const who = step.actor === 'p1' ? p1Name : step.actor === 'p2' ? p2Name : 'TBD';
	const act =
		step.action === 'protect' ? 'Protect' : step.action === 'ban' ? 'Ban' : 'Pick';
	return `${who} ${act}`;
}

export function formatActionVerb(action: DraftActionType): string {
	switch (action) {
		case 'protect':
			return 'to Protect';
		case 'ban':
			return 'to Ban';
		case 'pick':
			return 'to Pick';
		case 'tiebreaker':
			return 'Tiebreaker';
	}
}

/**
 * Checks whether a given map is eligible for the active flow step.
 * Returns { ok: true } or { ok: false, reason: string }.
 */
export function canApplyStepToMap(
	step: DraftFlowStep | null,
	map: PoolMap
): { ok: boolean; reason?: string } {
	if (!step) return { ok: false, reason: 'Draft complete' };

	switch (step.action) {
		case 'protect':
			if (map.protectedBy !== null) return { ok: false, reason: 'Already protected' };
			if (map.status !== 'available' && map.status !== 'picked') {
				return { ok: false, reason: 'Unavailable' };
			}
			return { ok: true };

		case 'ban':
			if (map.protectedBy !== null) return { ok: false, reason: 'Protected' };
			if (map.status !== 'available') return { ok: false, reason: 'Unavailable' };
			return { ok: true };

		case 'pick':
			if (map.status !== 'available') return { ok: false, reason: 'Already drafted' };
			return { ok: true };

		case 'tiebreaker':
			if (map.status !== 'available') return { ok: false, reason: 'Already drafted' };
			return { ok: true };
	}
}

/**
 * Converts BeatKhana!'s `PicksBansFlowRecord['picksBansFlow']` token list into overlay `DraftFlowStep[]`.
 * Ignores non-map-draft steps (`decideTeams`, `clearMaps`, `play`, `s1fp`, `s1fb`, `s2fp`, `s2fb`).
 */
export function parseBeatKhanaFlowSteps(
	parts: readonly string[],
	resolvedDynamicActors?: ReadonlyArray<PlayerSlot | null>,
	playedMapWinners?: ReadonlyArray<PlayerSlot | 'draw' | null>,
	swapStaticSides = false
): DraftFlowStep[] {
	// If the flow template itself contains a `clearMaps` token, only steps after the last clearMaps
	// align with BeatKhana's post-clear picksBans actions.
	let startIdx = 0;
	for (let i = 0; i < parts.length; i++) {
		if (String(parts[i] ?? '').trim().toLowerCase() === 'clearmaps') {
			startIdx = i + 1;
		}
	}

	const steps: DraftFlowStep[] = [];
	let mapStepIdx = 0;
	let playCount = 0;
	let priorPickCount = 0;

	const s1: PlayerSlot = swapStaticSides ? 'p2' : 'p1';
	const s2: PlayerSlot = swapStaticSides ? 'p1' : 'p2';

	const resolvePrevOutcomeActor = (wantWinner: boolean, stepIdx: number): PlayerSlot | null => {
		const recorded = resolvedDynamicActors?.[stepIdx] ?? null;
		if (recorded) return recorded;
		if (!playedMapWinners || playedMapWinners.length === 0) return null;

		let outcome: PlayerSlot | 'draw' | null = null;
		if (playCount > 0) {
			if (playedMapWinners.length >= playCount) {
				outcome = playedMapWinners[playCount - 1] ?? null;
			}
		} else if (priorPickCount > 0 && playedMapWinners.length >= priorPickCount) {
			outcome = playedMapWinners[priorPickCount - 1] ?? null;
		}

		if (outcome !== 'p1' && outcome !== 'p2') return null;
		if (wantWinner) return outcome;
		return outcome === 'p1' ? 'p2' : 'p1';
	};

	for (let i = startIdx; i < parts.length; i++) {
		const token = String(parts[i] ?? '').trim();
		switch (token) {
			case 's1p':
				steps.push({ actor: s1, action: 'pick' });
				mapStepIdx += 1;
				priorPickCount += 1;
				break;
			case 's2p':
				steps.push({ actor: s2, action: 'pick' });
				mapStepIdx += 1;
				priorPickCount += 1;
				break;
			case 's1b':
				steps.push({ actor: s1, action: 'ban' });
				mapStepIdx += 1;
				break;
			case 's2b':
				steps.push({ actor: s2, action: 'ban' });
				mapStepIdx += 1;
				break;
			case 'tbSet':
				steps.push({ actor: null, action: 'tiebreaker' });
				mapStepIdx += 1;
				break;
			case 'pwp':
				steps.push({ actor: resolvePrevOutcomeActor(true, mapStepIdx), action: 'pick' });
				mapStepIdx += 1;
				priorPickCount += 1;
				break;
			case 'plp':
				steps.push({ actor: resolvePrevOutcomeActor(false, mapStepIdx), action: 'pick' });
				mapStepIdx += 1;
				priorPickCount += 1;
				break;
			case 'pwb':
				steps.push({ actor: resolvePrevOutcomeActor(true, mapStepIdx), action: 'ban' });
				mapStepIdx += 1;
				break;
			case 'plb':
				steps.push({ actor: resolvePrevOutcomeActor(false, mapStepIdx), action: 'ban' });
				mapStepIdx += 1;
				break;
			case 'play':
				playCount += 1;
				break;
			default:
				// Ignore decideTeams and category flair picks/bans
				break;
		}
	}

	return steps;
}

/**
 * Computes the active step index so the flow:
 * 1. Waits on incomplete manual Protect steps (unless `manualProtectsDone` is set), and
 * 2. Immediately jumps past any Ban/Pick/TB steps already completed on BeatKhana! once protects are done.
 */
export function computeSyncedFlowStepIndex(flow: DraftFlowState, maps: readonly PoolMap[]): number {
	const steps = getEffectiveSteps(flow);
	if (steps.length === 0) return 0;

	const doneProtects = maps.filter((m) => m.protectedBy !== null).length;
	const boardNonProtects = maps.filter(
		(m) => m.status === 'banned' || m.status === 'picked' || m.status === 'tiebreaker'
	).length;
	const doneNonProtects = Math.max(flow.bkMapActionCount ?? 0, boardNonProtects);

	let usedProtects = 0;
	let usedNonProtects = 0;

	for (let i = 0; i < steps.length; i++) {
		const step = steps[i];
		if (step.action === 'protect') {
			if (flow.manualProtectsDone) continue;
			if (usedProtects < doneProtects) {
				usedProtects += 1;
				continue;
			}
			return i;
		}

		if (usedNonProtects < doneNonProtects) {
			usedNonProtects += 1;
			continue;
		}
		return i;
	}

	return steps.length;
}

/**
 * Counts how many manual Protect steps in the current flow still need operator input.
 */
export function countRemainingManualProtects(
	flow: DraftFlowState,
	maps: readonly PoolMap[]
): number {
	if (flow.manualProtectsDone) return 0;
	const totalProtects = flow.steps.filter((step) => step.action === 'protect').length;
	if (totalProtects === 0) return 0;
	const doneProtects = maps.filter((m) => m.protectedBy !== null).length;
	return Math.max(0, totalProtects - doneProtects);
}
