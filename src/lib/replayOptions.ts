export const syncOptions = [
	{ value: 'slow', label: 'Gradual time adjustment' },
	{ value: 'wait-for-all', label: 'Wait for every player, black until all found' }
] as const;

export const saberOptions = [
	{ value: 'default', label: 'Default' },
	{ value: 'beatkhana', label: 'BeatKhana' },
	{ value: 'cg5', label: 'CG5' },
	{ value: 'cube-community-new', label: 'Cube Community' },
	{ value: 'cube-community-v1', label: 'Cube Community V1' },
	{ value: 'euc', label: 'European Championship' },
	{ value: 'saba-cup', label: 'SABA Cup Saber' },
	{ value: 'sc-saber', label: 'SC Saber' },
	{ value: 'sc-saber-cc', label: 'SC Saber CC' },
	{ value: 'speed-cup', label: 'Speed Cup Saber' },
	{ value: 'spider-slider-sticks', label: 'Spider Slider Sticks' }
] as const;

export const lightOptions = [
	{ value: 'full', label: 'Full lighting' },
	{ value: 'static', label: 'Static lighting' },
	{ value: 'none', label: 'Lighting off' }
] as const;

export type ReplaySyncKind = (typeof syncOptions)[number]['value'];
export type ReplaySaberModel = (typeof saberOptions)[number]['value'];
export type ReplayLightMode = (typeof lightOptions)[number]['value'];
