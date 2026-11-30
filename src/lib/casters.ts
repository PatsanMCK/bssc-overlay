import {
	VALID_CORNER_POSITIONS,
	createDefaultCornerLayoutsForScenes,
	getDefaultCornerLayoutForScene,
	resolveCornerLayoutForScene
} from './cornerLayout';
import type {
	CastersOverlaySettings,
	CornerPosition,
	CornerSceneLayout,
	DiscordCasterMember,
	DiscordCastersLive,
	SceneId
} from './types';

export { VALID_CORNER_POSITIONS };

export const CORNER_OVERLAY_SCENES: SceneId[] = [
	'waiting',
	'picksbans',
	'preview',
	'gameplay',
	'mapend',
	'matchend'
];

export function getDefaultCornerLayout(
	scene: SceneId,
	position: CornerPosition = 'bottom-left'
): CornerSceneLayout {
	return getDefaultCornerLayoutForScene(scene, position);
}

export function createDefaultCornerLayouts(
	position: CornerPosition = 'bottom-left'
): Partial<Record<SceneId, CornerSceneLayout>> {
	return createDefaultCornerLayoutsForScenes(CORNER_OVERLAY_SCENES, position);
}

export function resolveCornerLayout(
	settings: CastersOverlaySettings,
	scene: SceneId
): CornerSceneLayout {
	return resolveCornerLayoutForScene(settings, scene, 'bottom-left');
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
