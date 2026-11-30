export function formatDuration(sec: number): string {
	const total = Math.max(0, Math.floor(sec));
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
