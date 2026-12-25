import type {
	CastersOverlaySettings,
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

/**
 * Dedicated built-in architectural Commentary Bay for each 1920x1080 scene.
 * When hidden or empty, each scene reclaims its bay space cleanly.
 */
export const CASTER_DOCK_BAYS: Record<SceneId, { label: string }> = {
	waiting: { label: 'Bottom Dock Bay' },
	picksbans: { label: 'Draft Bar Bay' },
	preview: { label: 'Preview & Showcase Bay' },
	gameplay: { label: 'Bottom HUD Bay' },
	mapend: { label: 'Map Banner Bay' },
	matchend: { label: 'Summary Bar Bay' },
	casters: { label: 'Full Commentary Stage' }
};

export function getCasterDockBay(scene: SceneId): { label: string } {
	return CASTER_DOCK_BAYS[scene] ?? CASTER_DOCK_BAYS.waiting;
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

export const MOCK_CASTERS_MEMBERS: readonly DiscordCasterMember[] = [
	{
		id: 'mock-caster-1',
		username: 'caster1',
		displayName: 'Caster 1',
		avatarUrl: '/saba-mark-white.png',
		selfMute: false,
		selfDeaf: false,
		serverMute: false,
		serverDeaf: false,
		speaking: true,
		inChannel: true
	},
	{
		id: 'mock-caster-2',
		username: 'caster2',
		displayName: 'Caster 2',
		avatarUrl: '/saba-mark-white.png',
		selfMute: false,
		selfDeaf: false,
		serverMute: false,
		serverDeaf: false,
		speaking: false,
		inChannel: true
	}
];

export function getVisibleCasters(
	live: DiscordCastersLive | undefined,
	settings: CastersOverlaySettings
): DiscordCasterMember[] {
	if (settings.mockEnabled) return [...MOCK_CASTERS_MEMBERS];
	const source = Array.isArray(live?.members) ? live.members : [];
	const excluded = new Set(Array.isArray(settings.excludedUserIds) ? settings.excludedUserIds : []);
	const seen = new Set<string>();
	const out: DiscordCasterMember[] = [];
	for (const m of source) {
		if (!m?.id || excluded.has(m.id) || seen.has(m.id)) continue;
		seen.add(m.id);
		out.push(m);
	}
	return out;
}

export function getCornerCasters(
	live: DiscordCastersLive | undefined,
	settings: CastersOverlaySettings
): DiscordCasterMember[] {
	if (settings.mockEnabled) return MOCK_CASTERS_MEMBERS.slice(0, 2);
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

export function shouldShowCastersDock(
	live: DiscordCastersLive | undefined,
	settings: CastersOverlaySettings,
	scene: SceneId
): boolean {
	if ((!live && !settings.mockEnabled) || !settings.cornerEnabled || scene === 'casters') return false;
	if (!Array.isArray(settings.cornerScenes) || !settings.cornerScenes.includes(scene)) return false;
	return getCornerCasters(live, settings).length > 0;
}
