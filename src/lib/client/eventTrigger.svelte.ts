import { onMount, untrack } from 'svelte';

/**
 * Shared sequence-gated event watcher with automatic timer cleanup and baseline WS sync suppression.
 */
export function createEventTrigger<T extends { seq: number }>(opts: {
	getEvent: () => T | null | undefined;
	getSynced: () => boolean;
	onTrigger: (event: T, schedule: (fn: () => void, ms: number) => void) => void;
	onClear?: () => void;
}) {
	let lastSeenSeq = untrack(() => opts.getEvent()?.seq ?? 0);
	let baselineSynced = untrack(() => opts.getSynced());
	let timers: ReturnType<typeof setTimeout>[] = [];

	function clearTimers() {
		for (const t of timers) clearTimeout(t);
		timers = [];
	}

	function schedule(fn: () => void, ms: number) {
		timers.push(setTimeout(fn, ms));
	}

	onMount(() => () => clearTimers());

	$effect(() => {
		const synced = opts.getSynced();
		const ev = opts.getEvent();
		const seq = ev?.seq ?? 0;

		if (!baselineSynced) {
			if (synced) {
				baselineSynced = true;
				lastSeenSeq = seq;
			}
			return;
		}
		if (!ev) {
			lastSeenSeq = 0;
			clearTimers();
			opts.onClear?.();
			return;
		}
		if (seq === lastSeenSeq) return;
		lastSeenSeq = seq;
		clearTimers();
		untrack(() => opts.onTrigger(ev, schedule));
	});

	return { clearTimers };
}
