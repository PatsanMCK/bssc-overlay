import type { BreakTimeoutState, OverlayState, PlayerSlot } from '$lib/types';

export function buildManualTechnicalBreak(nowMs: number, fallbackAvatar: string): BreakTimeoutState {
	return {
		active: true,
		guid: `local-tech-${nowMs}`,
		kind: 'technical',
		callerSlot: null,
		callerName: 'Technical Break',
		callerAvatar: fallbackAvatar,
		durationSeconds: 0,
		startedAtMs: nowMs,
		endsAtMs: null,
		source: 'manual'
	};
}

export function buildManualTeamBreak(
	d: OverlayState,
	slot: PlayerSlot | null,
	durationSeconds: number,
	nowMs: number,
	fallbackAvatar: string
): BreakTimeoutState {
	const dur = Math.max(15, Math.min(3600, Math.round(durationSeconds || 300)));
	const label = slot ? d[slot].name : 'Team Break';
	return {
		active: true,
		guid: `local-${nowMs}`,
		kind: 'team',
		callerSlot: slot,
		callerName: label,
		callerAvatar: (slot ? d[slot].avatarUrl : '') || fallbackAvatar,
		durationSeconds: dur,
		startedAtMs: nowMs,
		endsAtMs: nowMs + dur * 1000,
		source: 'manual'
	};
}

export function extendManualBreakTimeout(
	d: OverlayState,
	extraSec = 60,
	nowMs = Date.now()
): { ok: boolean; reason?: string; appliedSec?: number } {
	if (!d.breakTimeout.active || d.breakTimeout.kind === 'technical' || !d.breakTimeout.endsAtMs) {
		return { ok: false, reason: 'No active timed break to extend' };
	}
	if (d.breakTimeout.source === 'beatkhana') {
		return {
			ok: false,
			reason: 'BeatKhana! manages this break timer — cannot extend locally'
		};
	}
	if (typeof extraSec !== 'number' || !Number.isFinite(extraSec)) {
		return { ok: false, reason: 'Invalid extension duration' };
	}
	const safeExtra = Math.max(1, Math.min(3600, Math.round(extraSec)));
	d.breakTimeout.endsAtMs = Math.max(nowMs, d.breakTimeout.endsAtMs) + safeExtra * 1000;
	d.breakTimeout.durationSeconds = Math.min(86400, (d.breakTimeout.durationSeconds || 300) + safeExtra);
	return { ok: true, appliedSec: safeExtra };
}

export function clearBreakTimeout(d: OverlayState): void {
	d.breakTimeout.active = false;
	d.breakTimeout.guid = null;
	d.breakTimeout.endsAtMs = null;
}
