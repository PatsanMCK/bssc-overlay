import type {
	CastersOverlaySettings,
	CornerPosition,
	CornerSceneLayout,
	DiscordCasterMember,
	DiscordCastersLive,
	SceneId
} from './types';

export const CORNER_OVERLAY_SCENES: SceneId[] = [
	'waiting',
	'picksbans',
	'preview',
	'gameplay',
	'mapend',
	'matchend'
];

export const VALID_CORNER_POSITIONS: CornerPosition[] = [
	'top-left',
	'top-center',
	'top-right',
	'bottom-left',
	'bottom-center',
	'bottom-right'
];

export function getDefaultCornerLayout(
	scene: SceneId,
	position: CornerPosition = 'bottom-left'
): CornerSceneLayout {
	const isTop = position.startsWith('top-');
	const isCenter = position.endsWith('-center');
	const offsetX = isCenter ? 0 : 28;
	let offsetY = 24;

	if (isTop) {
		offsetY =
			scene === 'picksbans' || scene === 'gameplay' || scene === 'mapend' || scene === 'matchend'
				? 142
				: 24;
	} else {
		if (scene === 'picksbans') offsetY = 80;
		else if (scene === 'gameplay') offsetY = 58;
		else if (scene === 'waiting') offsetY = 84;
		else offsetY = 24;
	}

	return { position, offsetX, offsetY };
}

export function createDefaultCornerLayouts(
	position: CornerPosition = 'bottom-left'
): Partial<Record<SceneId, CornerSceneLayout>> {
	const layouts: Partial<Record<SceneId, CornerSceneLayout>> = {};
	for (const sc of CORNER_OVERLAY_SCENES) {
		layouts[sc] = getDefaultCornerLayout(sc, position);
	}
	return layouts;
}

export function resolveCornerLayout(
	settings: CastersOverlaySettings,
	scene: SceneId
): CornerSceneLayout {
	const fallbackPos = VALID_CORNER_POSITIONS.includes(settings.cornerPosition)
		? settings.cornerPosition
		: 'bottom-left';
	const fallback = getDefaultCornerLayout(scene, fallbackPos);
	const raw = settings.cornerLayouts?.[scene];
	if (raw && VALID_CORNER_POSITIONS.includes(raw.position)) {
		return {
			position: raw.position,
			offsetX: Number.isFinite(raw.offsetX) ? Math.round(raw.offsetX) : fallback.offsetX,
			offsetY: Number.isFinite(raw.offsetY) ? Math.round(raw.offsetY) : fallback.offsetY
		};
	}
	return fallback;
}

export function createEmptyCastersLive(): DiscordCastersLive {
	return {
		configured: false,
		enabled: false,
		joinVoice: false,
		status: 'disabled',
		error: null,
		botTag: null,
		guildId: null,
		guildName: null,
		channelId: null,
		channelName: null,
		members: [],
		updatedAtMs: 0
	};
}

export function getVisibleCasters(
	live: DiscordCastersLive,
	settings: CastersOverlaySettings
): DiscordCasterMember[] {
	const excluded = new Set(settings.excludedUserIds ?? []);
	return (live.members ?? []).filter((m) => !excluded.has(m.id));
}

export function getCornerCasters(
	live: DiscordCastersLive,
	settings: CastersOverlaySettings
): DiscordCasterMember[] {
	const visible = getVisibleCasters(live, settings);
	if (visible.length === 0) return [];

	const byId = new Map(visible.map((m) => [m.id, m]));
	const picked: DiscordCasterMember[] = [];
	const used = new Set<string>();

	const slot1 = settings.slot1UserId ? byId.get(settings.slot1UserId) : undefined;
	if (slot1) {
		picked.push(slot1);
		used.add(slot1.id);
	}

	const slot2 = settings.slot2UserId ? byId.get(settings.slot2UserId) : undefined;
	if (slot2 && !used.has(slot2.id)) {
		picked.push(slot2);
		used.add(slot2.id);
	}

	for (const m of visible) {
		if (picked.length >= 2) break;
		if (!used.has(m.id)) {
			picked.push(m);
			used.add(m.id);
		}
	}

	return picked.slice(0, 2);
}
