import type { PoolMap } from './types';

interface BeatSaberModifier {
	code: string;
	label: string;
	/** Mutually exclusive group (speed, arrows, or fail); selecting one replaces another in the same group */
	group?: 'speed' | 'arrows' | 'fail';
}

export const BEAT_SABER_MODIFIERS: BeatSaberModifier[] = [
	{ code: 'FS', label: 'Faster Song', group: 'speed' },
	{ code: 'SF', label: 'Super Fast', group: 'speed' },
	{ code: 'SS', label: 'Slower Song', group: 'speed' },
	{ code: 'DA', label: 'Disappearing Arrows', group: 'arrows' },
	{ code: 'GN', label: 'Ghost Notes', group: 'arrows' },
	{ code: 'NA', label: 'No Arrows', group: 'arrows' },
	{ code: 'PM', label: 'Pro Mode' },
	{ code: 'SC', label: 'Strict Angles' },
	{ code: 'SA', label: 'Small Notes' },
	{ code: 'NB', label: 'No Bombs' },
	{ code: 'NO', label: 'No Walls' },
	{ code: 'NF', label: 'No Fail', group: 'fail' },
	{ code: 'IF', label: 'Insta Fail', group: 'fail' }
];

const MODIFIER_BY_CODE = new Map(BEAT_SABER_MODIFIERS.map((m) => [m.code, m]));

export const DIFFICULTY_OPTIONS: { value: PoolMap['difficulty']; label: string }[] = [
	{ value: 'Easy', label: 'Easy' },
	{ value: 'Normal', label: 'Normal' },
	{ value: 'Hard', label: 'Hard' },
	{ value: 'Expert', label: 'Expert' },
	{ value: 'ExpertPlus', label: 'Expert+' }
];

export function toggleModifierList(current: string[] | undefined, code: string): string[] {
	const upper = String(code ?? '').trim().toUpperCase();
	if (!upper) return Array.isArray(current) ? [...current] : [];

	const group = MODIFIER_BY_CODE.get(upper)?.group;
	const out: string[] = [];
	let found = false;

	if (Array.isArray(current)) {
		for (let i = 0; i < current.length; i++) {
			const c = String(current[i] ?? '').trim().toUpperCase();
			if (!c) continue;
			if (c === upper) {
				found = true;
				continue;
			}
			if (out.includes(c)) continue;
			out.push(c);
		}
	}

	if (found) return out;
	if (group) {
		let write = 0;
		for (let i = 0; i < out.length; i++) {
			if (MODIFIER_BY_CODE.get(out[i])?.group !== group) {
				out[write++] = out[i];
			}
		}
		out.length = write;
	}
	out.push(upper);
	return out;
}
