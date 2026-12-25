import {
	DRAFT_FLOW_PRESETS,
	canApplyStepToMap,
	computeSyncedFlowStepIndex,
	createDraftFlowFromPreset,
	getEffectiveSteps
} from '$lib/draftFlows';
import type { DraftActionType, OverlayState, PlayerSlot, PoolMap } from '$lib/types';
import { selectActiveMap } from './matchActions';

export function reindexPickedMaps(maps: PoolMap[]): void {
	maps
		.filter((m) => m.status === 'picked')
		.sort((a, b) => (a.pickOrder ?? 999) - (b.pickOrder ?? 999))
		.forEach((m, i) => {
			m.pickOrder = i + 1;
		});
}

export function resetDraftFields(d: OverlayState): void {
	d.draftFlow.currentStepIndex = 0;
	d.draftFlow.bkMapActionCount = 0;
	d.draftFlow.manualProtectsDone = false;
	d.draftFlow.awaitingMapPlay = false;
	d.draftFlow.history = [];
	d.lastDraftEvent = null;
}

export function selectFlowPreset(
	d: OverlayState,
	presetId: string
): { ok: boolean; presetName?: string } {
	const preset = DRAFT_FLOW_PRESETS.find((p) => p.id === presetId);
	if (!preset) return { ok: false };
	if (!d.beatkhana.enabled) {
		for (const m of d.maps) {
			Object.assign(m, {
				status: 'available',
				actionedBy: null,
				pickOrder: null,
				protectedBy: null,
				winner: null
			});
		}
		d.lastDraftEvent = null;
	}
	const {
		bkMatchGuid = null,
		bkFlowSignature = null,
		bkMapActionCount = 0,
		manualProtectsDone = false
	} = d.draftFlow;
	d.bestOf = preset.bestOf;
	d.draftFlow = {
		...createDraftFlowFromPreset(preset.id, d.draftFlow.flipped, d.draftFlow.autoTiebreaker),
		bkMatchGuid: d.beatkhana.enabled ? bkMatchGuid : null,
		bkFlowSignature: d.beatkhana.enabled ? bkFlowSignature : null,
		bkMapActionCount: d.beatkhana.enabled ? bkMapActionCount : 0,
		manualProtectsDone: d.beatkhana.enabled ? manualProtectsDone : false
	};
	d.draftFlow.currentStepIndex = d.beatkhana.enabled
		? computeSyncedFlowStepIndex(d.draftFlow, d.maps)
		: 0;
	return { ok: true, presetName: preset.name };
}

export function applyCurrentFlowStep(
	d: OverlayState,
	mapId: string
): {
	ok: boolean;
	reason?: string;
	announcedProtect?: { slot: PlayerSlot | null; map: PoolMap };
} {
	const steps = getEffectiveSteps(d.draftFlow);
	const idx = d.draftFlow.currentStepIndex;
	const cur = steps[idx];
	const map = d.maps.find((m) => m.id === mapId);
	if (!cur || !map) return { ok: false, reason: 'No active step or map found' };

	const check = canApplyStepToMap(cur, map);
	if (!check.ok) return { ok: false, reason: check.reason ?? 'Cannot apply step to this map' };

	d.draftFlow.history.push({
		stepIndex: idx,
		mapId: map.id,
		action: cur.action,
		actor: cur.actor,
		prevStatus: map.status,
		prevActionedBy: map.actionedBy,
		prevPickOrder: map.pickOrder,
		prevProtectedBy: map.protectedBy
	});

	let eventKind: 'protect' | 'ban' | 'pick' | 'tb' = 'pick';
	if (cur.action === 'protect') {
		map.protectedBy = cur.actor;
		eventKind = 'protect';
	} else if (cur.action === 'ban') {
		map.status = 'banned';
		map.actionedBy = cur.actor;
		map.pickOrder = null;
		eventKind = 'ban';
	} else if (cur.action === 'pick') {
		map.status = 'picked';
		map.actionedBy = cur.actor;
		map.pickOrder = d.maps.reduce((acc, m) => Math.max(acc, m.pickOrder ?? 0), 0) + 1;
		selectActiveMap(d, map.id);
		eventKind = 'pick';
	} else {
		for (const m of d.maps) {
			if (m.status === 'tiebreaker') {
				m.status = 'available';
				m.actionedBy = null;
			}
		}
		map.status = 'tiebreaker';
		map.actionedBy = null;
		map.pickOrder = null;
		selectActiveMap(d, map.id);
		eventKind = 'tb';
	}

	d.lastDraftEvent = {
		seq: (d.lastDraftEvent?.seq ?? 0) + 1,
		mapId: map.id,
		kind: eventKind,
		by: eventKind === 'tb' ? null : cur.actor
	};

	d.draftFlow.currentStepIndex = Math.max(
		idx + 1,
		computeSyncedFlowStepIndex(d.draftFlow, d.maps)
	);
	d.draftFlow.awaitingMapPlay = cur.action === 'pick';

	const nextStep = steps[d.draftFlow.currentStepIndex];
	if (!d.beatkhana.enabled && d.draftFlow.autoTiebreaker && nextStep?.action === 'tiebreaker') {
		const remaining = d.maps.filter((m) => m.status === 'available');
		if (remaining.length === 1) {
			for (const m of d.maps) {
				if (m.status === 'tiebreaker') {
					m.status = 'available';
					m.actionedBy = null;
				}
			}
			const tbMap = remaining[0];
			d.draftFlow.history.push({
				stepIndex: d.draftFlow.currentStepIndex,
				mapId: tbMap.id,
				action: 'tiebreaker',
				actor: null,
				prevStatus: tbMap.status,
				prevActionedBy: tbMap.actionedBy,
				prevPickOrder: tbMap.pickOrder,
				prevProtectedBy: tbMap.protectedBy,
				autoAssigned: true
			});
			tbMap.status = 'tiebreaker';
			tbMap.actionedBy = null;
			tbMap.pickOrder = null;
			d.draftFlow.currentStepIndex += 1;
		}
	}

	return {
		ok: true,
		announcedProtect:
			cur.action === 'protect' ? { slot: cur.actor, map: { ...map } } : undefined
	};
}

export function undoLastFlowStep(d: OverlayState): {
	undone: boolean;
	nextActiveMapId: string | null;
} {
	if (d.draftFlow.history.length === 0) {
		return { undone: false, nextActiveMapId: d.activeMapId };
	}

	const popOne = () => {
		const last = d.draftFlow.history.pop();
		if (!last) return null;
		const map = d.maps.find((m) => m.id === last.mapId);
		if (map) {
			map.status = last.prevStatus;
			map.actionedBy = last.prevActionedBy;
			map.pickOrder = last.prevPickOrder;
			map.protectedBy = last.prevProtectedBy;
		}
		if (last.action === 'protect') d.draftFlow.manualProtectsDone = false;
		d.draftFlow.currentStepIndex = last.stepIndex;
		return last;
	};

	const first = popOne();
	const last =
		first?.autoAssigned && d.draftFlow.history.length > 0 ? (popOne() ?? first) : first;
	d.draftFlow.awaitingMapPlay = false;
	reindexPickedMaps(d.maps);

	if (last) {
		d.lastDraftEvent = {
			seq: (d.lastDraftEvent?.seq ?? 0) + 1,
			mapId: last.mapId,
			kind: 'clear',
			by: null
		};
		if (last.action === 'pick' || last.action === 'tiebreaker') {
			const picked = d.maps
				.filter((m) => m.status === 'picked')
				.sort((a, b) => (a.pickOrder ?? 0) - (b.pickOrder ?? 0));
			const fallback =
				picked[picked.length - 1] ?? d.maps.find((m) => m.status === 'tiebreaker') ?? d.maps[0];
			if (fallback) {
				d.activeMapId = fallback.id;
				d.preview.mapId = fallback.id;
			}
		}
	}

	return { undone: Boolean(last), nextActiveMapId: d.activeMapId ?? d.maps[0]?.id ?? null };
}

export function toggleProtect(
	d: OverlayState,
	mapId: string,
	slot: PlayerSlot
): { announcedProtect: { slot: PlayerSlot; map: PoolMap } | null } {
	const map = d.maps.find((m) => m.id === mapId);
	if (!map) return { announcedProtect: null };
	let announcedProtect: { slot: PlayerSlot; map: PoolMap } | null = null;
	if (map.protectedBy === slot) {
		map.protectedBy = null;
		d.draftFlow.manualProtectsDone = false;
	} else {
		map.protectedBy = slot;
		if (map.status === 'banned') {
			map.status = 'available';
			map.actionedBy = null;
		}
		announcedProtect = { slot, map: { ...map } };
	}
	d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
	d.lastDraftEvent = {
		seq: (d.lastDraftEvent?.seq ?? 0) + 1,
		mapId,
		kind: map.protectedBy ? 'protect' : 'clear',
		by: map.protectedBy
	};
	return { announcedProtect };
}

export function setMapStatus(
	d: OverlayState,
	mapId: string,
	kind: 'pick' | 'ban' | 'tb' | 'clear',
	slot: PlayerSlot | null = null
): void {
	const map = d.maps.find((m) => m.id === mapId);
	if (!map) return;
	if ((kind === 'pick' || kind === 'ban') && !slot) return;
	if (kind === 'pick' && slot) {
		if (map.status !== 'picked') {
			map.pickOrder = d.maps.reduce((acc, m) => Math.max(acc, m.pickOrder ?? 0), 0) + 1;
		}
		map.status = 'picked';
		map.actionedBy = slot;
		selectActiveMap(d, map.id);
		d.draftFlow.awaitingMapPlay = true;
	} else if (kind === 'ban' && slot) {
		map.status = 'banned';
		map.actionedBy = slot;
		map.pickOrder = null;
		map.protectedBy = null;
		map.winner = null;
		d.draftFlow.awaitingMapPlay = false;
	} else if (kind === 'tb') {
		for (const m of d.maps) {
			if (m.status === 'tiebreaker') {
				m.status = 'available';
				m.actionedBy = null;
			}
		}
		map.status = 'tiebreaker';
		map.actionedBy = null;
		map.pickOrder = null;
		selectActiveMap(d, map.id);
		d.draftFlow.awaitingMapPlay = false;
	} else {
		Object.assign(map, {
			status: 'available',
			actionedBy: null,
			pickOrder: null,
			protectedBy: null,
			winner: null
		});
		d.draftFlow.manualProtectsDone = false;
		d.draftFlow.awaitingMapPlay = false;
	}
	reindexPickedMaps(d.maps);
	d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
	d.lastDraftEvent = { seq: (d.lastDraftEvent?.seq ?? 0) + 1, mapId, kind, by: slot };
}

export function resetDraftOnly(d: OverlayState): void {
	for (const m of d.maps) {
		Object.assign(m, {
			status: 'available',
			actionedBy: null,
			pickOrder: null,
			protectedBy: null,
			winner: null
		});
	}
	resetDraftFields(d);
}

export function addCustomStep(d: OverlayState, action: DraftActionType, actor: PlayerSlot): void {
	d.draftFlow.presetId = 'custom';
	d.draftFlow.flowName = 'Custom Match Flow';
	d.draftFlow.steps.push({
		action,
		actor: action === 'tiebreaker' ? null : actor
	});
}

export function removeCustomStep(d: OverlayState, index: number): void {
	if (index < 0 || index >= d.draftFlow.steps.length) return;
	d.draftFlow.presetId = 'custom';
	d.draftFlow.flowName = 'Custom Match Flow';
	d.draftFlow.steps.splice(index, 1);
	if (index < d.draftFlow.currentStepIndex) {
		d.draftFlow.currentStepIndex = Math.max(0, d.draftFlow.currentStepIndex - 1);
	} else if (d.draftFlow.currentStepIndex > d.draftFlow.steps.length) {
		d.draftFlow.currentStepIndex = d.draftFlow.steps.length;
	}
	d.draftFlow.history = d.draftFlow.history
		.filter((h) => h.stepIndex !== index)
		.map((h) => (h.stepIndex > index ? { ...h, stepIndex: h.stepIndex - 1 } : h));
}

export function moveCustomStep(d: OverlayState, index: number, delta: -1 | 1): boolean {
	const target = index + delta;
	if (index < 0 || target < 0 || index >= d.draftFlow.steps.length || target >= d.draftFlow.steps.length) {
		return false;
	}
	d.draftFlow.presetId = 'custom';
	d.draftFlow.flowName = 'Custom Match Flow';
	const [item] = d.draftFlow.steps.splice(index, 1);
	d.draftFlow.steps.splice(target, 0, item);
	if (d.draftFlow.currentStepIndex === index) d.draftFlow.currentStepIndex = target;
	else if (d.draftFlow.currentStepIndex === target) d.draftFlow.currentStepIndex = index;
	d.draftFlow.history = d.draftFlow.history.map((h) =>
		h.stepIndex === index
			? { ...h, stepIndex: target }
			: h.stepIndex === target
				? { ...h, stepIndex: index }
				: h
	);
	return true;
}
