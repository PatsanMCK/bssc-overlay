import {
	VALID_CORNER_POSITIONS,
	createDefaultCornerLayoutsForScenes,
	getDefaultCornerLayoutForScene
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

/**
 * Curated, collision-free fixed spots on the 1920x1080 canvas for the universal
 * 360px 1-caster / 2-caster Casters dock.
 */
export const FIXED_CASTER_SPOTS: Record<SceneId, CornerSceneLayout & { label: string }> = {
	waiting: { position: 'top-center', offsetX: 0, offsetY: 136, label: 'Top-Center Bay' },
	picksbans: { position: 'top-left', offsetX: 48, offsetY: 135, label: 'Draft Bar Left' },
	preview: { position: 'top-left', offsetX: 44, offsetY: 32, label: 'Top-Left' },
	gameplay: { position: 'bottom-right', offsetX: 490, offsetY: 65, label: 'Bottom HUD Bay' },
	mapend: { position: 'top-right', offsetX: 56, offsetY: 179, label: 'Map Banner Right' },
	matchend: { position: 'bottom-center', offsetX: 0, offsetY: 18, label: 'Summary Bar Center' },
	casters: { position: 'bottom-left', offsetX: 28, offsetY: 24, label: 'Bottom-Left' }
};

export function getFixedCasterSpot(scene: SceneId): CornerSceneLayout & { label: string } {
	return FIXED_CASTER_SPOTS[scene] ?? FIXED_CASTER_SPOTS.waiting;
}

export function getDefaultCornerLayout(
	scene: SceneId,
	position?: CornerPosition
): CornerSceneLayout {
	if (!position) {
		const fixed = getFixedCasterSpot(scene);
		return { position: fixed.position, offsetX: fixed.offsetX, offsetY: fixed.offsetY };
	}
	return getDefaultCornerLayoutForScene(scene, position);
}

export function createDefaultCornerLayouts(
	position?: CornerPosition
): Partial<Record<SceneId, CornerSceneLayout>> {
	if (!position) {
		const layouts: Partial<Record<SceneId, CornerSceneLayout>> = {};
		for (const sc of CORNER_OVERLAY_SCENES) {
			layouts[sc] = getDefaultCornerLayout(sc);
		}
		return layouts;
	}
	return createDefaultCornerLayoutsForScenes(CORNER_OVERLAY_SCENES, position);
}

export function resolveCornerLayout(
	_settings: CastersOverlaySettings,
	scene: SceneId
): CornerSceneLayout {
	const fixed = getFixedCasterSpot(scene);
	return { position: fixed.position, offsetX: fixed.offsetX, offsetY: fixed.offsetY };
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
