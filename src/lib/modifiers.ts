import type { PoolMap } from './types';

export interface BeatSaberModifier {
	code: string;
	label: string;
	/** Mutually exclusive group (e.g. speed or arrows); selecting one replaces another in the same group */
	group?: 'speed' | 'arrows';
}

export const BEAT_SABER_MODIFIERS: BeatSaberModifier[] = [
	{ code: 'FS', label: 'Faster Song', group: 'speed' },
	{ code: 'SF', label: 'Super Fast', group: 'speed' },
	{ code: 'SS', label: 'Slower Song', group: 'speed' },
	{ code: 'DA', label: 'Disappearing Arrows', group: 'arrows' },
	{ code: 'GN', label: 'Ghost Notes', group: 'arrows' },
	{ code: 'PM', label: 'Pro Mode' },
	{ code: 'SC', label: 'Strict Angles' },
	{ code: 'SA', label: 'Small Notes' },
	{ code: 'NB', label: 'No Bombs' },
	{ code: 'NO', label: 'No Walls' },
	{ code: 'NA', label: 'No Arrows' },
	{ code: 'NF', label: 'No Fail' },
	{ code: 'IF', label: 'Insta Fail' }
];

export const DIFFICULTY_OPTIONS: { value: PoolMap['difficulty']; label: string }[] = [
	{ value: 'Easy', label: 'Easy' },
	{ value: 'Normal', label: 'Normal' },
	{ value: 'Hard', label: 'Hard' },
	{ value: 'Expert', label: 'Expert' },
	{ value: 'ExpertPlus', label: 'Expert+' }
];

export function toggleModifierList(current: string[] | undefined, code: string): string[] {
	const list = Array.isArray(current) ? [...current] : [];
	if (list.includes(code)) {
		return list.filter((c) => c !== code);
	}
	const def = BEAT_SABER_MODIFIERS.find((m) => m.code === code);
	const filtered = def?.group
		? list.filter((c) => {
				const existing = BEAT_SABER_MODIFIERS.find((m) => m.code === c);
				return existing?.group !== def.group;
			})
		: list;
	return [...filtered, code];
}

export function formatModifiers(mods: string[] | undefined): string {
	if (!mods || mods.length === 0) return '';
	return mods.join(' + ');
}
