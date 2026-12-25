import type { CornerPosition, CornerSceneLayout, SceneId } from './types';

export const VALID_CORNER_POSITIONS: CornerPosition[] = [
	'top-left',
	'top-center',
	'top-right',
	'bottom-left',
	'bottom-center',
	'bottom-right'
];
const VALID_CORNER_SET = new Set<string>(VALID_CORNER_POSITIONS);
const MIN_CORNER_OFFSET = -1920;
const MAX_CORNER_OFFSET = 1920;

function clampCornerOffset(value: unknown, fallback: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	return Math.max(MIN_CORNER_OFFSET, Math.min(MAX_CORNER_OFFSET, Math.round(value)));
}

export function getDefaultCornerLayoutForScene(
	scene: SceneId,
	position: CornerPosition,
	castersTopOffset = 24
): CornerSceneLayout {
	const offsetX = position.endsWith('-center') ? 0 : 28;
	let offsetY = 24;
	if (position.startsWith('top-')) {
		offsetY =
			scene === 'picksbans' || scene === 'gameplay' || scene === 'mapend' || scene === 'matchend'
				? 142
				: scene === 'casters'
					? castersTopOffset
					: 24;
	} else if (scene === 'picksbans') offsetY = 80;
	else if (scene === 'gameplay') offsetY = 58;
	else if (scene === 'waiting') offsetY = 84;
	return { position, offsetX, offsetY };
}

export function createDefaultCornerLayoutsForScenes(
	scenes: readonly SceneId[],
	position: CornerPosition,
	castersTopOffset = 24
): Partial<Record<SceneId, CornerSceneLayout>> {
	const layouts: Partial<Record<SceneId, CornerSceneLayout>> = {};
	for (let i = 0; i < scenes.length; i++) {
		const sc = scenes[i];
		layouts[sc] = getDefaultCornerLayoutForScene(sc, position, castersTopOffset);
	}
	return layouts;
}

export function normalizeCornerLayouts(
	rawLayouts: Partial<Record<SceneId, CornerSceneLayout>> | undefined,
	scenes: readonly SceneId[],
	fallbackPos: CornerPosition,
	castersTopOffset = 24
): Partial<Record<SceneId, CornerSceneLayout>> {
	const safeFallback = VALID_CORNER_SET.has(fallbackPos) ? fallbackPos : 'bottom-right';
	const layouts: Partial<Record<SceneId, CornerSceneLayout>> = {};
	for (let i = 0; i < scenes.length; i++) {
		const sc = scenes[i];
		const raw = rawLayouts?.[sc];
		const pos = raw && VALID_CORNER_SET.has(raw.position) ? raw.position : safeFallback;
		const def = getDefaultCornerLayoutForScene(sc, pos, castersTopOffset);
		layouts[sc] = raw && VALID_CORNER_SET.has(raw.position)
			? {
					position: pos,
					offsetX: clampCornerOffset(raw.offsetX, def.offsetX),
					offsetY: clampCornerOffset(raw.offsetY, def.offsetY)
				}
			: def;
	}
	return layouts;
}

export function resolveCornerLayoutForScene(
	settings: {
		cornerPosition: CornerPosition;
		cornerLayouts?: Partial<Record<SceneId, CornerSceneLayout>>;
	},
	scene: SceneId,
	defaultPosition: CornerPosition,
	castersTopOffset = 24
): CornerSceneLayout {
	const raw = settings.cornerLayouts?.[scene];
	if (raw && VALID_CORNER_SET.has(raw.position)) {
		const def = getDefaultCornerLayoutForScene(scene, raw.position, castersTopOffset);
		return {
			position: raw.position,
			offsetX: clampCornerOffset(raw.offsetX, def.offsetX),
			offsetY: clampCornerOffset(raw.offsetY, def.offsetY)
		};
	}
	const fallbackPos = VALID_CORNER_SET.has(settings.cornerPosition)
		? settings.cornerPosition
		: defaultPosition;
	return getDefaultCornerLayoutForScene(scene, fallbackPos, castersTopOffset);
}

export function getCornerAlignMode(position: CornerPosition): 'left' | 'center' | 'right' {
	return position.endsWith('-center')
		? 'center'
		: position.endsWith('-right')
			? 'right'
			: 'left';
}

export function getCornerPositionStyle(layout: CornerSceneLayout): string {
	const x = clampCornerOffset(layout.offsetX, 0);
	const y = clampCornerOffset(layout.offsetY, 0);
	const vProp = layout.position.startsWith('top-') ? `top: ${y}px;` : `bottom: ${y}px;`;
	const align = getCornerAlignMode(layout.position);
	const hProp =
		align === 'center'
			? `left: 50%; transform: translateX(calc(-50% + ${x}px));`
			: align === 'right'
				? `right: ${x}px;`
				: `left: ${x}px;`;
	return `${vProp} ${hProp}`;
}
