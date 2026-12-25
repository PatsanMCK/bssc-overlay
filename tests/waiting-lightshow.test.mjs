import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { registerSvelteKitLibHooks } from './prop.mjs';

registerSvelteKitLibHooks();

const {
	CHROVIEWER_ORIGIN,
	buildChroViewerLightshowUrl,
	buildShowcaseConfig,
	createDefaultWaitingLightshowConfig,
	mapPoolToLightshowEntries,
	normalizeBeatSaverMapToEntry,
	normalizeWaitingLightshowConfig,
	parseLightshowSongMessage,
	resolveActiveLightshowQueue
} = await import('../src/lib/waiting/lightshowConfig.ts');
const { createDefaultState } = await import('../src/lib/defaultState.ts');

describe('Waiting Lightshow Config', () => {
	it('mapPoolToLightshowEntries converts pool maps and skips entries without hash or key', () => {
		const baseMap = createDefaultState().maps[0];
		const entries = mapPoolToLightshowEntries([
			{
				...baseMap,
				key: '25f',
				hash: 'a'.repeat(40),
				songName: 'Freedom Dive',
				songAuthorName: 'xi',
				levelAuthorName: 'TestMapper',
				coverUrl: 'https://example.com/cover.jpg',
				characteristic: 'Standard',
				difficulty: 'ExpertPlus',
				duration: 245.7
			},
			{
				...baseMap,
				id: 'missing',
				key: '',
				hash: ''
			}
		]);

		assert.equal(entries.length, 1);
		assert.deepEqual(entries[0], {
			reference: '25f',
			key: '25f',
			hash: 'a'.repeat(40),
			name: 'Freedom Dive',
			artist: 'xi',
			mapper: 'TestMapper',
			coverUrl: 'https://example.com/cover.jpg',
			characteristic: 'Standard',
			difficulty: 'ExpertPlus',
			durationSeconds: 246
		});
	});

	it('normalizeBeatSaverMapToEntry prefers Lightshow diffs over Standard and normalizes metadata', () => {
		const lightshowPreferred = normalizeBeatSaverMapToEntry({
			id: '1a2b',
			metadata: {
				songName: 'Neon Horizon',
				songAuthorName: 'Camellia',
				levelAuthorName: 'MapperX',
				duration: 210
			},
			versions: [
				{
					hash: 'ABCD'.repeat(10),
					coverURL: 'https://cdn.beatsaver.com/cover.jpg',
					diffs: [
						{ characteristic: 'Standard', difficulty: 'ExpertPlus' },
						{ characteristic: 'Lightshow', difficulty: 'Hard' },
						{ characteristic: 'Lightshow', difficulty: 'Expert' }
					]
				}
			]
		});

		assert.ok(lightshowPreferred);
		assert.equal(lightshowPreferred.key, '1a2b');
		assert.equal(lightshowPreferred.hash, 'abcd'.repeat(10));
		assert.equal(lightshowPreferred.characteristic, 'Lightshow');
		assert.equal(lightshowPreferred.difficulty, 'Expert');

		const standardFallback = normalizeBeatSaverMapToEntry({
			id: '99f',
			metadata: { songName: 'Fallback Map', duration: 0 },
			versions: [
				{
					hash: '1234'.repeat(10),
					diffs: [
						{ characteristic: 'Standard', difficulty: 'Normal' },
						{ characteristic: 'Standard', difficulty: 'ExpertPlus' }
					]
				}
			]
		});

		assert.ok(standardFallback);
		assert.equal(standardFallback.characteristic, 'Standard');
		assert.equal(standardFallback.difficulty, 'ExpertPlus');
		assert.equal(standardFallback.durationSeconds, 180);
		assert.equal(normalizeBeatSaverMapToEntry(null), null);
	});

	it('resolveActiveLightshowQueue handles custom, pool, and deduplicated both sources', () => {
		const baseMap = createDefaultState().maps[0];
		const poolMaps = [
			{ ...baseMap, key: '111', hash: '1'.repeat(40), songName: 'Pool One' },
			{ ...baseMap, key: '222', hash: '2'.repeat(40), songName: 'Pool Two' }
		];
		const customEntry = {
			reference: '111',
			key: '111',
			hash: '1'.repeat(40),
			name: 'Custom Override',
			artist: 'Artist',
			mapper: 'Mapper',
			coverUrl: '',
			characteristic: 'Lightshow',
			difficulty: 'Expert',
			durationSeconds: 180
		};
		const customExtra = {
			...customEntry,
			reference: '333',
			key: '333',
			hash: '3'.repeat(40),
			name: 'Custom Extra'
		};

		const cfg = {
			...createDefaultWaitingLightshowConfig(),
			customMaps: [customEntry, customExtra]
		};

		assert.equal(resolveActiveLightshowQueue({ ...cfg, source: 'custom' }, poolMaps).length, 2);
		assert.equal(resolveActiveLightshowQueue({ ...cfg, source: 'pool' }, poolMaps).length, 2);

		const both = resolveActiveLightshowQueue({ ...cfg, source: 'both' }, poolMaps);
		assert.equal(both.length, 3);
		assert.deepEqual(
			both.map((m) => m.key),
			['111', '333', '222']
		);
		assert.equal(both[0].name, 'Custom Override');
	});

	it('buildShowcaseConfig and buildChroViewerLightshowUrl produce valid ChroViewer Zen parameters', () => {
		assert.equal(
			buildChroViewerLightshowUrl([], {
				loop: true,
				playbackMode: 'order',
				masterVolume: 0.75,
				useMapEnvironment: true
			}),
			null
		);

		const entries = [
			{
				reference: '25f',
				key: '25f',
				hash: 'a'.repeat(40),
				name: 'Zen Song',
				artist: 'Composer',
				mapper: 'Mapper',
				coverUrl: '',
				characteristic: 'Standard',
				difficulty: 'ExpertPlus',
				durationSeconds: 200
			}
		];

		const showcase = buildShowcaseConfig(entries, {
			loop: false,
			playbackMode: 'random'
		});
		assert.equal(showcase.loop, false);
		assert.equal(showcase.playbackMode, 'random');
		assert.equal(showcase.lastMap, null);
		assert.equal(showcase.targetAtMs, null);
		assert.equal(showcase.maps.length, 1);

		const urlStr = buildChroViewerLightshowUrl(entries, {
			loop: true,
			playbackMode: 'order',
			masterVolume: 1.5,
			useMapEnvironment: false,
			reloadNonce: 2
		});
		assert.ok(urlStr?.startsWith(CHROVIEWER_ORIGIN));
		const parsed = new URL(urlStr);
		assert.equal(parsed.searchParams.get('showcase'), 'true');
		assert.equal(parsed.searchParams.get('lightshow'), 'full-lightshow');
		assert.equal(parsed.searchParams.get('lights'), 'full-lightshow');
		assert.equal(parsed.searchParams.get('hideUI'), 'true');
		assert.equal(parsed.searchParams.get('disableGameUI'), 'true');
		assert.equal(parsed.searchParams.get('hidePlatform'), 'true');
		assert.equal(parsed.searchParams.get('isolatedSettings'), 'true');
		assert.equal(parsed.searchParams.get('qualityPreset'), 'broadcast');
		assert.equal(parsed.searchParams.get('hitsounds'), 'false');
		assert.equal(parsed.searchParams.get('hitsoundVolume'), '0');
		assert.equal(parsed.searchParams.get('masterVolume'), '1');
		assert.equal(parsed.searchParams.get('songVolume'), '1');
		assert.deepEqual(JSON.parse(parsed.searchParams.get('settings')), {
			useMapEnvironment: false
		});
		assert.equal(JSON.parse(parsed.searchParams.get('showcaseConfig')).maps[0].key, '25f');
	});

	it('parseLightshowSongMessage enriches postMessage events from queue entries and handles null', () => {
		const entries = [
			{
				reference: '25f',
				key: '25f',
				hash: 'b'.repeat(40),
				name: 'Zen Track',
				artist: 'Camellia',
				mapper: 'LightMapper',
				coverUrl: 'https://example.com/art.jpg',
				characteristic: 'Lightshow',
				difficulty: 'Expert',
				durationSeconds: 240
			}
		];

		assert.equal(parseLightshowSongMessage({ type: 'other' }, entries), null);
		assert.equal(
			parseLightshowSongMessage({ type: 'beatkhana:lightshow-current-song', song: null }, entries),
			null
		);

		const nowPlaying = parseLightshowSongMessage(
			{
				type: 'beatkhana:lightshow-current-song',
				song: {
					reference: '25f',
					key: '25f',
					hash: 'B'.repeat(40),
					name: 'Zen Track',
					characteristic: 'Lightshow',
					difficulty: 'Expert',
					currentSeconds: 60,
					durationSeconds: 240,
					progressPercent: 25
				}
			},
			entries
		);

		assert.ok(nowPlaying);
		assert.equal(nowPlaying.artist, 'Camellia');
		assert.equal(nowPlaying.mapper, 'LightMapper');
		assert.equal(nowPlaying.coverUrl, 'https://example.com/art.jpg');
		assert.equal(nowPlaying.currentSeconds, 60);
		assert.equal(nowPlaying.progressPercent, 25);
	});

	it('normalizeWaitingLightshowConfig validates fields, clamps volume, and caps/sanitizes customMaps', () => {
		const defaults = createDefaultWaitingLightshowConfig();
		assert.deepEqual(normalizeWaitingLightshowConfig(null), defaults);
		assert.deepEqual(normalizeWaitingLightshowConfig('bad'), defaults);

		const overlong = Array.from({ length: 205 }, (_, i) => ({
			reference: `k${i}`,
			key: `k${i}`,
			hash: '',
			name: `Map ${i}`,
			characteristic: 'Standard',
			difficulty: 'ExpertPlus',
			durationSeconds: 120
		}));

		const normalized = normalizeWaitingLightshowConfig({
			source: 'both',
			playbackMode: 'random',
			loop: false,
			masterVolume: 2.5,
			useMapEnvironment: false,
			reloadNonce: 4.9,
			updatedAtMs: 1700000000000,
			customMaps: [{ bad: true }, ...overlong]
		});

		assert.equal(normalized.source, 'both');
		assert.equal(normalized.playbackMode, 'random');
		assert.equal(normalized.loop, false);
		assert.equal(normalized.masterVolume, 1);
		assert.equal(normalized.useMapEnvironment, false);
		assert.equal(normalized.reloadNonce, 4);
		assert.equal(normalized.updatedAtMs, 1700000000000);
		assert.equal(normalized.customMaps.length, 200);
		assert.equal(normalized.customMaps[0].key, 'k0');

		const fallbackFields = normalizeWaitingLightshowConfig({
			source: 'invalid',
			playbackMode: 'invalid',
			masterVolume: -0.4,
			reloadNonce: -5,
			updatedAtMs: -1
		});
		assert.equal(fallbackFields.source, 'pool');
		assert.equal(fallbackFields.playbackMode, 'order');
		assert.equal(fallbackFields.masterVolume, 0);
		assert.equal(fallbackFields.reloadNonce, 0);
		assert.equal(fallbackFields.updatedAtMs, 0);

		const coverSanitized = normalizeWaitingLightshowConfig({
			customMaps: [
				{ reference: 'a1', name: 'X'.repeat(400), coverUrl: 'http://192.168.1.1/track.png' },
				{ reference: 'a2', name: 'Ok', coverUrl: 'javascript:alert(1)' },
				{ reference: 'a3', name: 'ProtoRel', coverUrl: '//evil.example/x.png' },
				{ reference: 'a4', name: 'ValidHttps', coverUrl: 'https://cdn.beatsaver.com/abc.jpg' },
				{ reference: 'a5', name: 'ValidLocal', coverUrl: '/pools/cover.png' }
			]
		});
		assert.equal(coverSanitized.customMaps[0].name.length, 240);
		assert.equal(coverSanitized.customMaps[0].coverUrl, '');
		assert.equal(coverSanitized.customMaps[1].coverUrl, '');
		assert.equal(coverSanitized.customMaps[2].coverUrl, '');
		assert.equal(coverSanitized.customMaps[3].coverUrl, 'https://cdn.beatsaver.com/abc.jpg');
		assert.equal(coverSanitized.customMaps[4].coverUrl, '/pools/cover.png');
	});

	it('regression: ignores em-dash key, handles null masterVolume/progressPercent, and caps ChroViewer URL length', () => {
		const baseMap = createDefaultState().maps[0];
		const hash = 'c'.repeat(40);
		const entries = mapPoolToLightshowEntries([{ ...baseMap, key: '—', hash, coverUrl: 'javascript:alert(1)' }]);
		assert.equal(entries.length, 1);
		assert.equal(entries[0].key, '');
		assert.equal(entries[0].reference, hash);
		assert.equal(entries[0].coverUrl, '');

		// null / '' masterVolume falls back to default (0.75), not 0
		assert.equal(normalizeWaitingLightshowConfig({ masterVolume: null }).masterVolume, 0.75);
		assert.equal(normalizeWaitingLightshowConfig({ masterVolume: '' }).masterVolume, 0.75);

		// null progressPercent falls back to computed currentSeconds / durationSeconds ratio
		const song = parseLightshowSongMessage(
			{
				type: 'beatkhana:lightshow-current-song',
				song: { key: '25f', name: 'Track', currentSeconds: 60, durationSeconds: 240, progressPercent: null }
			},
			[]
		);
		assert.equal(song?.progressPercent, 25);

		// 200-entry queue stays under 6000-char URL budget to prevent HTTP 414
		const hugeQueue = Array.from({ length: 200 }, (_, i) => ({
			reference: `k${i}`,
			key: `k${i}`,
			hash: i.toString(16).padStart(40, '0'),
			name: `Very Long Song Name Number ${i} Featuring Artist`,
			artist: 'Artist',
			mapper: 'Mapper',
			coverUrl: '',
			characteristic: 'Standard',
			difficulty: 'ExpertPlus',
			durationSeconds: 180
		}));
		const url = buildChroViewerLightshowUrl(hugeQueue, {
			loop: true,
			playbackMode: 'order',
			masterVolume: 0.75,
			useMapEnvironment: true
		});
		assert.ok(url && url.length <= 6000, `URL exceeded 6000-char cap: ${url?.length}`);
	});
});
