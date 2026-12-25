import { sanitizeMediaUrl } from '$lib/mediaUrl';
import type { PoolMap } from '$lib/types';
import type {
	LightshowDifficulty,
	LightshowMapEntry,
	LightshowNowPlaying,
	LightshowPlaybackMode,
	WaitingLightshowConfig
} from './types';

export const CHROVIEWER_ORIGIN = 'https://chroviewer.artemis.shyyluna.dev';
const MAX_CHROVIEWER_URL_LENGTH = 6000;

function optionalFiniteNumber(raw: unknown): number | undefined {
	if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return undefined;
	const num = typeof raw === 'number' ? raw : Number(raw);
	return Number.isFinite(num) ? num : undefined;
}

const DIFFICULTY_RANK: Record<LightshowDifficulty, number> = {
	Easy: 1,
	Normal: 2,
	Hard: 3,
	Expert: 4,
	ExpertPlus: 5
};

export function createDefaultWaitingLightshowConfig(): WaitingLightshowConfig {
	return {
		source: 'pool',
		customMaps: [],
		playbackMode: 'order',
		loop: true,
		masterVolume: 0.75,
		useMapEnvironment: true,
		reloadNonce: 0,
		updatedAtMs: 0
	};
}

export function normalizeLightshowDifficulty(raw: unknown): LightshowDifficulty {
	const cleaned = String(raw ?? '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z+]/g, '');
	if (cleaned === 'easy') return 'Easy';
	if (cleaned === 'normal') return 'Normal';
	if (cleaned === 'hard') return 'Hard';
	if (cleaned === 'expert') return 'Expert';
	if (cleaned === 'expertplus' || cleaned === 'expert+') return 'ExpertPlus';
	return 'ExpertPlus';
}

function clampVolume(value: number, fallback = 0.75): number {
	return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
}

function sanitizeDuration(raw: unknown, fallback = 180): number {
	const num = optionalFiniteNumber(raw);
	return num !== undefined && num > 0 ? Math.min(86400, Math.round(num)) : fallback;
}

function entryIdentity(entry: Pick<LightshowMapEntry, 'hash' | 'key' | 'reference'>): string {
	return (entry.hash || entry.key || entry.reference).trim().toLowerCase();
}

export function mapPoolToLightshowEntries(maps: readonly PoolMap[]): LightshowMapEntry[] {
	const out: LightshowMapEntry[] = [];
	for (const map of maps) {
		const hash = String(map.hash ?? '').trim();
		const rawKey = String(map.key ?? '').trim();
		const key = rawKey === '—' ? '' : rawKey;
		const reference = key || hash;
		if (!reference) continue;

		out.push({
			reference,
			key,
			hash,
			name: String(map.songName ?? '').trim() || reference,
			artist: String(map.songAuthorName ?? '').trim(),
			mapper: String(map.levelAuthorName ?? '').trim(),
			coverUrl: sanitizeCoverUrl(map.coverUrl),
			characteristic: String(map.characteristic ?? '').trim() || 'Standard',
			difficulty: normalizeLightshowDifficulty(map.difficulty),
			durationSeconds: sanitizeDuration(map.duration, 180)
		});
	}
	return out;
}

export function normalizeBeatSaverMapToEntry(raw: unknown): LightshowMapEntry | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const doc = raw as Record<string, unknown>;
	const meta =
		doc.metadata && typeof doc.metadata === 'object'
			? (doc.metadata as Record<string, unknown>)
			: {};
	const versions = Array.isArray(doc.versions) ? doc.versions : [];
	const version =
		versions.find((v) => v && typeof v === 'object') as Record<string, unknown> | undefined;
	if (!version) return null;

	const key = String(doc.id ?? '').trim();
	const hash = String(version.hash ?? '').trim().toLowerCase();
	const reference = key || hash;
	if (!reference) return null;

	const rawDiffs = Array.isArray(version.diffs)
		? version.diffs.filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
		: [];

	const pickHighest = (list: Record<string, unknown>[]) => {
		if (list.length === 0) return null;
		let best = list[0];
		let bestRank = DIFFICULTY_RANK[normalizeLightshowDifficulty(best.difficulty)];
		for (let i = 1; i < list.length; i++) {
			const rank = DIFFICULTY_RANK[normalizeLightshowDifficulty(list[i].difficulty)];
			if (rank > bestRank) {
				best = list[i];
				bestRank = rank;
			}
		}
		return best;
	};

	const lightshowDiffs = rawDiffs.filter(
		(d) => String(d.characteristic ?? '').trim().toLowerCase() === 'lightshow'
	);
	const standardDiffs = rawDiffs.filter(
		(d) => String(d.characteristic ?? '').trim().toLowerCase() === 'standard'
	);
	const chosen = pickHighest(lightshowDiffs) ?? pickHighest(standardDiffs) ?? rawDiffs[0] ?? null;

	const characteristic = chosen
		? String(chosen.characteristic ?? '').trim() || 'Standard'
		: 'Standard';
	const difficulty = chosen ? normalizeLightshowDifficulty(chosen.difficulty) : 'ExpertPlus';

	return {
		reference,
		key,
		hash,
		name: String(meta.songName ?? doc.name ?? '').trim() || reference,
		artist: String(meta.songAuthorName ?? '').trim(),
		mapper: String(meta.levelAuthorName ?? '').trim(),
		coverUrl: sanitizeCoverUrl(version.coverURL),
		characteristic,
		difficulty,
		durationSeconds: sanitizeDuration(meta.duration, 180)
	};
}

export function resolveActiveLightshowQueue(
	config: WaitingLightshowConfig,
	poolMaps: readonly PoolMap[]
): LightshowMapEntry[] {
	if (config.source === 'custom') {
		return [...config.customMaps];
	}
	const poolEntries = mapPoolToLightshowEntries(poolMaps);
	if (config.source === 'pool') {
		return poolEntries;
	}
	const seen = new Set<string>();
	const merged: LightshowMapEntry[] = [];
	for (const entry of [...config.customMaps, ...poolEntries]) {
		const id = entryIdentity(entry);
		if (!id || seen.has(id)) continue;
		seen.add(id);
		merged.push(entry);
	}
	return merged;
}

export function buildShowcaseConfig(
	entries: readonly LightshowMapEntry[],
	opts: {
		loop: boolean;
		playbackMode: LightshowPlaybackMode;
		targetAtMs?: number | null;
	}
) {
	return {
		maps: entries.map((e) => ({
			reference: e.reference || e.key || e.hash,
			key: e.key,
			hash: e.hash,
			name: e.name,
			characteristic: e.characteristic || 'Standard',
			difficulty: normalizeLightshowDifficulty(e.difficulty),
			durationSeconds: sanitizeDuration(e.durationSeconds, 180)
		})),
		loop: Boolean(opts.loop),
		playbackMode: opts.playbackMode === 'random' ? 'random' : 'order',
		lastMap: null,
		targetAtMs:
			opts.targetAtMs !== undefined && opts.targetAtMs !== null && Number.isFinite(opts.targetAtMs)
				? opts.targetAtMs
				: null
	};
}

export function buildChroViewerLightshowUrl(
	entries: readonly LightshowMapEntry[],
	opts: {
		loop: boolean;
		playbackMode: LightshowPlaybackMode;
		masterVolume: number;
		useMapEnvironment: boolean;
		reloadNonce?: number;
	}
): string | null {
	if (entries.length === 0) return null;

	const clampedVol = clampVolume(opts.masterVolume);
	const makeUrl = (subset: readonly LightshowMapEntry[], compactNames = false): string => {
		const normalizedSubset = compactNames
			? subset.map((e) => ({ ...e, name: e.name.slice(0, 48) }))
			: subset;
		const showcaseConfig = buildShowcaseConfig(normalizedSubset, {
			loop: opts.loop,
			playbackMode: opts.playbackMode
		});

		const params = new URLSearchParams({
			showcase: 'true',
			showcaseConfig: JSON.stringify(showcaseConfig),
			lightshow: 'full-lightshow',
			lights: 'full-lightshow',
			hideUI: 'true',
			disableGameUI: 'true',
			hidePlatform: 'true',
			isolatedSettings: 'true',
			qualityPreset: 'broadcast',
			maxFps: '60',
			renderScale: '1',
			hitsounds: 'false',
			hitsoundVolume: '0',
			masterVolume: String(clampedVol),
			songVolume: String(clampedVol),
			settings: JSON.stringify({ useMapEnvironment: Boolean(opts.useMapEnvironment) })
		});

		if (
			opts.reloadNonce !== undefined &&
			Number.isFinite(opts.reloadNonce) &&
			opts.reloadNonce > 0
		) {
			params.set('_r', String(Math.floor(opts.reloadNonce)));
		}

		return `${CHROVIEWER_ORIGIN}/?${params.toString()}`;
	};

	const fullUrl = makeUrl(entries, false);
	if (fullUrl.length <= MAX_CHROVIEWER_URL_LENGTH) return fullUrl;

	// Trim names first, then binary-search max entry count that fits safely below HTTP 414 limits
	const compactFull = makeUrl(entries, true);
	if (compactFull.length <= MAX_CHROVIEWER_URL_LENGTH) return compactFull;

	let lo = 1;
	let hi = entries.length;
	let best = makeUrl(entries.slice(0, 1), true);
	while (lo <= hi) {
		const mid = Math.floor((lo + hi) / 2);
		const candidate = makeUrl(entries.slice(0, mid), true);
		if (candidate.length <= MAX_CHROVIEWER_URL_LENGTH) {
			best = candidate;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return best;
}

export function parseLightshowSongMessage(
	data: unknown,
	entries: readonly LightshowMapEntry[]
): LightshowNowPlaying | null {
	if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
	const msg = data as Record<string, unknown>;
	if (msg.type !== 'beatkhana:lightshow-current-song') return null;
	if (!msg.song || typeof msg.song !== 'object' || Array.isArray(msg.song)) return null;

	const song = msg.song as Record<string, unknown>;
	const key = String(song.key ?? '').trim();
	const hash = String(song.hash ?? '').trim();
	const reference = String(song.reference ?? (key || hash)).trim();
	const name = String(song.name ?? '').trim();
	if (!name && !key && !hash) return null;

	const hashLow = hash.toLowerCase();
	const keyLow = key.toLowerCase();
	const matched = entries.find(
		(e) =>
			(hashLow && e.hash.toLowerCase() === hashLow) ||
			(keyLow && e.key.toLowerCase() === keyLow)
	);

	const durationRaw = optionalFiniteNumber(song.durationSeconds);
	const durationSeconds =
		durationRaw !== undefined && durationRaw > 0
			? durationRaw
			: (matched?.durationSeconds ?? 180);

	const currentRaw = optionalFiniteNumber(song.currentSeconds);
	const currentSeconds = currentRaw !== undefined && currentRaw >= 0 ? currentRaw : 0;

	const progressRaw = optionalFiniteNumber(song.progressPercent);
	const progressPercent =
		progressRaw !== undefined
			? Math.max(0, Math.min(100, progressRaw))
			: durationSeconds > 0
				? Math.max(0, Math.min(100, (currentSeconds / durationSeconds) * 100))
				: 0;

	return {
		reference: reference || matched?.reference || key || hash,
		key: key || matched?.key || '',
		hash: hash || matched?.hash || '',
		name: name || matched?.name || reference,
		artist: matched?.artist ?? '',
		mapper: matched?.mapper ?? '',
		coverUrl: matched?.coverUrl ?? '',
		characteristic:
			String(song.characteristic ?? matched?.characteristic ?? 'Standard').trim() || 'Standard',
		difficulty: normalizeLightshowDifficulty(song.difficulty ?? matched?.difficulty),
		durationSeconds,
		currentSeconds,
		progressPercent
	};
}

function sanitizeCoverUrl(raw: unknown): string {
	return sanitizeMediaUrl(raw, '', { maxLength: 512 });
}

function sanitizeSavedEntry(raw: unknown): LightshowMapEntry | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const item = raw as Record<string, unknown>;
	const key = String(item.key ?? '').trim().slice(0, 32);
	const hash = String(item.hash ?? '').trim().slice(0, 64);
	const reference = String(item.reference ?? (key || hash)).trim().slice(0, 64);
	if (!reference) return null;
	return {
		reference,
		key,
		hash,
		name: String(item.name ?? '').trim().slice(0, 240) || reference,
		artist: String(item.artist ?? '').trim().slice(0, 160),
		mapper: String(item.mapper ?? '').trim().slice(0, 160),
		coverUrl: sanitizeCoverUrl(item.coverUrl),
		characteristic: String(item.characteristic ?? '').trim().slice(0, 48) || 'Standard',
		difficulty: normalizeLightshowDifficulty(item.difficulty),
		durationSeconds: sanitizeDuration(item.durationSeconds, 180)
	};
}

export function normalizeWaitingLightshowConfig(raw: unknown): WaitingLightshowConfig {
	const defaults = createDefaultWaitingLightshowConfig();
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
	const parsed = raw as Record<string, unknown>;
	const source =
		parsed.source === 'custom' || parsed.source === 'pool' || parsed.source === 'both'
			? parsed.source
			: defaults.source;
	const playbackMode = parsed.playbackMode === 'random' ? 'random' : 'order';
	const customMaps = Array.isArray(parsed.customMaps)
		? parsed.customMaps
				.map(sanitizeSavedEntry)
				.filter((x): x is LightshowMapEntry => x !== null)
				.slice(0, 200)
		: [];
	const reloadRaw = optionalFiniteNumber(parsed.reloadNonce);
	const reloadNonce =
		reloadRaw !== undefined && reloadRaw >= 0 ? Math.floor(reloadRaw) : defaults.reloadNonce;
	const updatedRaw = optionalFiniteNumber(parsed.updatedAtMs);
	const updatedAtMs =
		updatedRaw !== undefined && updatedRaw >= 0 ? updatedRaw : defaults.updatedAtMs;
	const volumeRaw = optionalFiniteNumber(parsed.masterVolume);

	return {
		source,
		customMaps,
		playbackMode,
		loop: parsed.loop !== false,
		masterVolume: clampVolume(volumeRaw ?? Number.NaN, defaults.masterVolume),
		useMapEnvironment: parsed.useMapEnvironment !== false,
		reloadNonce,
		updatedAtMs
	};
}
