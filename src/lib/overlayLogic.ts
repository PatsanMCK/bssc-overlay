import type {
	BreakTimeoutState,
	CountdownState,
	PlayedMapResult,
	PlayerSlot,
	PoolMap,
	ReplayCallEvent
} from './types';

export const ROLL_DELAYS_MS = [70, 75, 85, 95, 110, 130, 155, 185, 225, 275, 330] as const;

export function computePreviewTargetVolume(
	baseVolume: number,
	showcaseVolume: number,
	isBlurredShowcase: boolean
): number {
	const safeBase = Number.isFinite(baseVolume) ? Math.max(0, Math.min(1, baseVolume)) : 0.85;
	if (!isBlurredShowcase) return safeBase;
	const safeShowcase = Number.isFinite(showcaseVolume)
		? Math.max(0, Math.min(1, showcaseVolume))
		: 0.3;
	return Math.min(safeBase, safeShowcase);
}

export function computeFadeGain(elapsedMs: number, durationMs: number): number {
	if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
	if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 1;
	if (elapsedMs >= durationMs) return 0;
	const t = elapsedMs / durationMs;
	return (1 - t) * (1 - t);
}

export function shouldShowPreviewShowcase(opts: {
	hasVideo: boolean;
	forceShowcase: boolean;
	blurAfterSeconds: number;
	elapsedSec: number;
	ended?: boolean;
}): boolean {
	if (!opts.hasVideo) return false;
	if (opts.forceShowcase) return true;
	const delay = Number.isFinite(opts.blurAfterSeconds) ? opts.blurAfterSeconds : 20;
	if (delay <= 0) return false;
	return opts.elapsedSec >= delay || Boolean(opts.ended);
}

export function getPoolTier(mapCount: number): 'lg' | 'md' | 'sm' | 'xs' {
	if (mapCount <= 4) return 'lg';
	if (mapCount <= 6) return 'md';
	if (mapCount <= 9) return 'sm';
	return 'xs';
}

export function showProtectCorners(map: Pick<PoolMap, 'protectedBy' | 'winner'>): boolean {
	return Boolean(map.protectedBy) && !map.winner;
}

export function isBreakLive(
	t: Pick<BreakTimeoutState, 'active' | 'kind' | 'endsAtMs'> | null | undefined,
	nowMs: number
): boolean {
	if (!t || !t.active) return false;
	if (t.kind === 'technical' || t.endsAtMs == null) return true;
	return Number.isFinite(t.endsAtMs) && t.endsAtMs > nowMs;
}

export function computeBreakProgress(
	endsAtMs: number | null | undefined,
	durationSeconds: number,
	nowMs: number
): number {
	if (endsAtMs == null || !Number.isFinite(endsAtMs)) return 1;
	const safeDur = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 300;
	const totalMs = Math.max(1000, safeDur * 1000);
	const leftMs = Math.max(0, endsAtMs - nowMs);
	return Math.max(0, Math.min(1, leftMs / totalMs));
}

export function buildSideSelectRollSchedule(
	winnerSlot: PlayerSlot,
	hasRolls: boolean
): Array<{ slot: PlayerSlot; delayMs: number; fakeP1: number | null; fakeP2: number | null }> {
	const oppositeSlot: PlayerSlot = winnerSlot === 'p1' ? 'p2' : 'p1';
	const out: Array<{ slot: PlayerSlot; delayMs: number; fakeP1: number | null; fakeP2: number | null }> = [];
	for (let i = 0; i < ROLL_DELAYS_MS.length; i++) {
		const remaining = ROLL_DELAYS_MS.length - 1 - i;
		const slot: PlayerSlot = remaining % 2 === 0 ? winnerSlot : oppositeSlot;
		out.push({
			slot,
			delayMs: ROLL_DELAYS_MS[i],
			fakeP1: hasRolls ? ((i * 23 + 17) % 100) + 1 : null,
			fakeP2: hasRolls ? ((i * 37 + 41) % 100) + 1 : null
		});
	}
	return out;
}

export function hasReplayToBeat(ev: Pick<ReplayCallEvent, 'toBeatAccuracy' | 'toBeatScore'> | null | undefined): boolean {
	if (!ev) return false;
	const hasAcc = typeof ev.toBeatAccuracy === 'number' && Number.isFinite(ev.toBeatAccuracy) && ev.toBeatAccuracy > 0;
	const hasScore = typeof ev.toBeatScore === 'number' && Number.isFinite(ev.toBeatScore) && ev.toBeatScore > 0;
	return hasAcc || hasScore;
}

export function formatReplaysLeftPill(replaysMax: number, replaysRemaining: number): string {
	if (replaysMax > 1 && replaysRemaining > 0) {
		return `${replaysRemaining} ${replaysRemaining === 1 ? 'Replay' : 'Replays'} Left`;
	}
	return 'No Replays Left';
}

export function computeWaitingCountdownSec(cd: CountdownState, nowMs: number): number {
	if (cd.running && typeof cd.targetTimeMs === 'number' && Number.isFinite(cd.targetTimeMs)) {
		return Math.max(0, Math.ceil((cd.targetTimeMs - nowMs) / 1000));
	}
	const rem = Number.isFinite(cd.remainingSeconds) ? cd.remainingSeconds : 0;
	if (!cd.running || typeof cd.startedAtMs !== 'number' || !Number.isFinite(cd.startedAtMs)) {
		return Math.max(0, Math.floor(rem));
	}
	const elapsed = Math.max(0, Math.floor((nowMs - cd.startedAtMs) / 1000));
	return Math.max(0, Math.floor(rem - elapsed));
}

export function formatWaitingCountdown(totalSeconds: number): { text: string; hasHours: boolean; isLong: boolean } {
	const total = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const pad = (n: number) => String(n).padStart(2, '0');
	if (h >= 100) {
		const days = Math.floor(h / 24);
		const remHours = h % 24;
		return { text: `${days}d ${pad(remHours)}:${pad(m)}`, hasHours: true, isLong: true };
	}
	if (h > 0) {
		return { text: `${pad(h)}:${pad(m)}:${pad(s)}`, hasHours: true, isLong: false };
	}
	return { text: `${pad(m)}:${pad(s)}`, hasHours: false, isLong: false };
}

export function computeTugOfWar(
	p1Acc: number,
	p2Acc: number,
	isLive: boolean,
	maxDiff = 2.5
): { p1Width: number; p2Width: number; diff: number; leading: PlayerSlot | null } {
	const a1 = Number.isFinite(p1Acc) ? Math.max(0, Math.min(100, p1Acc)) : 0;
	const a2 = Number.isFinite(p2Acc) ? Math.max(0, Math.min(100, p2Acc)) : 0;
	const diff = Math.abs(a1 - a2);
	const leading: PlayerSlot | null = a1 > a2 ? 'p1' : a2 > a1 ? 'p2' : null;
	if (!isLive || (a1 === 0 && a2 === 0) || diff <= 0 || !leading) {
		return { p1Width: 0, p2Width: 0, diff, leading };
	}
	const safeMaxDiff = Number.isFinite(maxDiff) && maxDiff > 0 ? maxDiff : 2.5;
	const normalized = Math.min(1, diff / safeMaxDiff);
	const extent = Math.sqrt(normalized) * 50;
	return {
		p1Width: leading === 'p1' ? extent : 0,
		p2Width: leading === 'p2' ? extent : 0,
		diff,
		leading
	};
}

export function computeMatchAggregates(list: readonly PlayedMapResult[]): {
	p1: { avgAcc: number; misses: number; fcs: number };
	p2: { avgAcc: number; misses: number; fcs: number };
} {
	if (list.length === 0) {
		return {
			p1: { avgAcc: 0, misses: 0, fcs: 0 },
			p2: { avgAcc: 0, misses: 0, fcs: 0 }
		};
	}
	let p1Acc = 0, p2Acc = 0, p1Misses = 0, p2Misses = 0, p1Fcs = 0, p2Fcs = 0;
	for (const m of list) {
		p1Acc += Number.isFinite(m.p1?.accuracy) ? m.p1.accuracy : 0;
		p2Acc += Number.isFinite(m.p2?.accuracy) ? m.p2.accuracy : 0;
		p1Misses += Number.isFinite(m.p1?.misses) ? m.p1.misses : 0;
		p2Misses += Number.isFinite(m.p2?.misses) ? m.p2.misses : 0;
		if (m.p1?.fullCombo) p1Fcs += 1;
		if (m.p2?.fullCombo) p2Fcs += 1;
	}
	const n = list.length;
	return {
		p1: { avgAcc: p1Acc / n, misses: p1Misses, fcs: p1Fcs },
		p2: { avgAcc: p2Acc / n, misses: p2Misses, fcs: p2Fcs }
	};
}
