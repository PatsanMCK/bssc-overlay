import type { CornerPosition, CornerSceneLayout, SceneId } from './types';

export const VALID_CORNER_POSITIONS: CornerPosition[] = [
	'top-left',
	'top-center',
	'top-right',
	'bottom-left',
	'bottom-center',
	'bottom-right'
];

export function getDefaultCornerLayoutForScene(
	scene: SceneId,
	position: CornerPosition,
	castersTopOffset = 24
): CornerSceneLayout {
	const isTop = position.startsWith('top-');
	const offsetX = position.endsWith('-center') ? 0 : 28;
	let offsetY = 24;

	if (isTop) {
		offsetY =
			scene === 'picksbans' || scene === 'gameplay' || scene === 'mapend' || scene === 'matchend'
				? 142
				: scene === 'casters'
					? castersTopOffset
					: 24;
	} else {
		if (scene === 'picksbans') offsetY = 80;
		else if (scene === 'gameplay') offsetY = 58;
		else if (scene === 'waiting') offsetY = 84;
	}

	return { position, offsetX, offsetY };
}

export function createDefaultCornerLayoutsForScenes(
	scenes: readonly SceneId[],
	position: CornerPosition,
	castersTopOffset = 24
): Partial<Record<SceneId, CornerSceneLayout>> {
	const layouts: Partial<Record<SceneId, CornerSceneLayout>> = {};
	for (const sc of scenes) {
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
	const layouts = createDefaultCornerLayoutsForScenes(scenes, fallbackPos, castersTopOffset);
	for (const sc of scenes) {
		const raw = rawLayouts?.[sc];
		if (raw && VALID_CORNER_POSITIONS.includes(raw.position)) {
			const def = getDefaultCornerLayoutForScene(sc, raw.position, castersTopOffset);
			layouts[sc] = {
				position: raw.position,
				offsetX: Number.isFinite(raw.offsetX) ? Math.round(raw.offsetX) : def.offsetX,
				offsetY: Number.isFinite(raw.offsetY) ? Math.round(raw.offsetY) : def.offsetY
			};
		}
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
	const fallbackPos = VALID_CORNER_POSITIONS.includes(settings.cornerPosition)
		? settings.cornerPosition
		: defaultPosition;
	const fallback = getDefaultCornerLayoutForScene(scene, fallbackPos, castersTopOffset);
	const raw = settings.cornerLayouts?.[scene];
	if (raw && VALID_CORNER_POSITIONS.includes(raw.position)) {
		const posDefault = getDefaultCornerLayoutForScene(scene, raw.position, castersTopOffset);
		return {
			position: raw.position,
			offsetX: Number.isFinite(raw.offsetX) ? Math.round(raw.offsetX) : posDefault.offsetX,
			offsetY: Number.isFinite(raw.offsetY) ? Math.round(raw.offsetY) : posDefault.offsetY
		};
	}
	return fallback;
}

export function getCornerAlignMode(position: CornerPosition): 'left' | 'center' | 'right' {
	return position.endsWith('-center')
		? 'center'
		: position.endsWith('-right')
			? 'right'
			: 'left';
}

export function getCornerPositionStyle(layout: CornerSceneLayout): string {
	const x = Number.isFinite(layout.offsetX) ? Math.round(layout.offsetX) : 0;
	const y = Number.isFinite(layout.offsetY) ? Math.round(layout.offsetY) : 0;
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
