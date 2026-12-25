import { normDiscordName } from '$lib/shared/runtimeHelpers.mjs';

export { normDiscordName };

export function finiteNonNeg(raw: unknown, fallback = 0): number {
	if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return fallback;
	const n = typeof raw === 'number' ? raw : Number(raw);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function normalizeAccuracy(raw: unknown): number {
	const n = typeof raw === 'number' ? raw : Number(raw);
	if (!Number.isFinite(n) || n <= 0) return 0;
	const pct = n <= 1 ? n * 100 : n;
	return Math.min(100, Math.max(0, pct));
}

export function formatAcc(raw: unknown, digits = 2): string {
	const n = typeof raw === 'number' ? raw : Number(raw);
	return (Number.isFinite(n) ? n : 0).toFixed(digits);
}

export function formatScore(raw: unknown): string {
	const n = typeof raw === 'number' ? raw : Number(raw);
	return (Number.isFinite(n) ? Math.floor(n) : 0).toLocaleString();
}

export function collectNumericIds(...sources: unknown[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	const push = (val: unknown) => {
		if (Array.isArray(val)) {
			for (const item of val) push(item);
			return;
		}
		const s = val != null ? String(val).trim() : '';
		if (/^\d+$/.test(s) && !seen.has(s)) {
			seen.add(s);
			out.push(s);
		}
	};
	for (const src of sources) push(src);
	return out;
}

export function formatDuration(sec: number): string {
	const total = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
	const mins = Math.floor(total / 60);
	const secs = total % 60;
	return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatDurationMs(ms: number): string {
	return formatDuration(ms / 1000);
}

export function formatDifficulty(diff: string): string {
	return diff === 'ExpertPlus' ? 'Expert+' : diff;
}

export function prefersReducedMotion(): boolean {
	return (
		typeof window !== 'undefined' &&
		window.matchMedia('(prefers-reduced-motion: reduce)').matches
	);
}
