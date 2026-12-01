import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_LIB_DIR = path.join(ROOT_DIR, 'src', 'lib');

// Resolve SvelteKit `$lib/...` and extensionless `.ts` imports natively in Node
registerHooks({
	resolve(specifier, context, nextResolve) {
		const tryFile = (basePath) => {
			for (const candidate of [basePath, `${basePath}.ts`, `${basePath}.mjs`, `${basePath}.js`]) {
				if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
					return { url: pathToFileURL(candidate).href, shortCircuit: true };
				}
			}
			return null;
		};

		if (specifier.startsWith('$lib/')) {
			const hit = tryFile(path.join(SRC_LIB_DIR, specifier.slice(5)));
			if (hit) return hit;
		}
		if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
			const parentDir = path.dirname(fileURLToPath(context.parentURL));
			const hit = tryFile(path.resolve(parentDir, specifier));
			if (hit) return hit;
		}
		return nextResolve(specifier, context);
	}
});

const {
	isRollBotMessage,
	extractRoller,
	extractRollValue
} = await import('../src/lib/server/discordRollWatcher.mjs');
const { OPEN_ENDED_CHUNK_BYTES, parseByteRange, resolvePreviewFile } = await import(
	'../src/lib/previewMedia.ts'
);
const {
	canApplyStepToMap,
	computeSyncedFlowStepIndex,
	createDraftFlowFromPreset,
	parseBeatKhanaFlowSteps
} = await import('../src/lib/draftFlows.ts');
const {
	applyBeatKhanaOverlayToState,
	parseMatchStartTimeMs
} = await import('../src/lib/services/beatkhanaProcessor.ts');
const { createDefaultState } = await import('../src/lib/defaultState.ts');
const {
	suggestSpotifyRedirectUri,
	validateSpotifyRedirectUri
} = await import('../src/lib/server/spotifyService.mjs');
const {
	getCornerAlignMode,
	getCornerPositionStyle,
	normalizeCornerLayouts
} = await import('../src/lib/cornerLayout.ts');
const { CORNER_OVERLAY_SCENES, getFixedCasterSpot } = await import('../src/lib/casters.ts');
const { formatDifficulty, formatDuration, formatDurationMs } = await import('../src/lib/format.ts');

describe('Discord Roll Watcher invariants', () => {
	it('extracts valid 1..100 rolls and rejects 4-digit truncation or die bounds', () => {
		assert.equal(extractRollValue({ content: '<@123> You rolled 80' }), 80);
		assert.equal(extractRollValue({ content: 'You rolled a **100**' }), 100);
		assert.equal(extractRollValue({ content: 'You rolled a 100-sided die and got **42**' }), 42);
		assert.equal(extractRollValue({ content: '<@123> rolled 1-100: **42**' }), 42);
		assert.equal(extractRollValue({ content: 'You rolled a 1000' }), null);
		assert.equal(extractRollValue({ content: 'You rolled 0' }), null);
		assert.equal(extractRollValue({ content: 'You rolled 101' }), null);
	});

	it('ignores non-roll Dyno moderation messages', () => {
		assert.equal(
			isRollBotMessage({
				author: { bot: true, id: '155149108183695360', username: 'Dyno' },
				content: '<@123> Warning #2'
			}),
			false
		);
		assert.equal(
			isRollBotMessage({
				author: { bot: true, id: '155149108183695360', username: 'Dyno' },
				content: '<@123> You rolled 80'
			}),
			true
		);
		assert.equal(
			isRollBotMessage({
				author: { bot: true, id: '999', username: 'The Roller' },
				interaction_metadata: { name: 'roll', user: { id: '555', username: 'Alice' } },
				content: '80'
			}),
			true
		);
	});

	it('extracts roller from interaction, mentions, or embed-only mentions', () => {
		const fromEmbed = extractRoller({
			author: { bot: true, id: '155149108183695360' },
			embeds: [{ description: '<@123456789012345678> rolled **84**' }]
		});
		assert.equal(fromEmbed?.userId, '123456789012345678');
	});
});

describe('Draft Flow invariants', () => {
	it('does not prematurely resolve future pwp/plp steps when play tokens are absent', () => {
		const steps = parseBeatKhanaFlowSteps(
			['s1b', 's2b', 's1p', 'plp', 'plp'],
			['p1', 'p2', 'p1', 'p2'],
			['p1'] // Only Map 1 finished; Map 2 (step 3) has NOT finished yet
		);
		assert.equal(steps[3].actor, 'p2');
		assert.equal(steps[4].actor, null);
	});

	it('allows manual protect on both available and already-picked maps, but not banned', () => {
		const protectStep = { actor: 'p1', action: 'protect' };
		const baseMap = createDefaultState().maps[0];
		assert.equal(canApplyStepToMap(protectStep, { ...baseMap, status: 'available', protectedBy: null }).ok, true);
		assert.equal(canApplyStepToMap(protectStep, { ...baseMap, status: 'picked', protectedBy: null }).ok, true);
		assert.equal(canApplyStepToMap(protectStep, { ...baseMap, status: 'banned', protectedBy: null }).ok, false);
		assert.equal(canApplyStepToMap(protectStep, { ...baseMap, status: 'available', protectedBy: 'p2' }).ok, false);
	});

	it('holds flow step on incomplete manual protects and advances once done', () => {
		const flow = createDraftFlowFromPreset('bo5-7maps', false);
		const maps = createDefaultState().maps;
		assert.equal(computeSyncedFlowStepIndex(flow, maps), 0);
		maps[0].protectedBy = 'p1';
		assert.equal(computeSyncedFlowStepIndex(flow, maps), 1);
		maps[1].protectedBy = 'p2';
		assert.equal(computeSyncedFlowStepIndex(flow, maps), 2);
	});
});

describe('BeatKhana Processor invariants', () => {
	it('parses ISO, numeric, and numeric-string Unix timestamps (sec and ms)', () => {
		assert.equal(parseMatchStartTimeMs(1732977600), 1732977600000);
		assert.equal(parseMatchStartTimeMs(1732977600000), 1732977600000);
		assert.equal(parseMatchStartTimeMs('1732977600'), 1732977600000);
		assert.equal(parseMatchStartTimeMs('1732977600000'), 1732977600000);
		assert.equal(parseMatchStartTimeMs('2026-11-30T15:00:00Z'), Date.parse('2026-11-30T15:00:00Z'));
		assert.equal(parseMatchStartTimeMs(''), null);
		assert.equal(parseMatchStartTimeMs(0), null);
		assert.equal(parseMatchStartTimeMs('not-a-date'), null);
	});

	it('does not false-tie non-ASCII player names in SideSelectEvent roll matching', () => {
		const state = createDefaultState();
		state.draftFlow.bkMatchGuid = 'match-1';
		state.draftFlow.bkSide1TeamGuid = null;
		state.p1.name = 'さば';
		state.p2.name = 'るな';

		const rolls = {
			enabled: true,
			configured: true,
			status: 'watching',
			error: null,
			channelId: 'ch-1',
			p1Roll: {
				messageId: '1',
				userId: 'u1',
				username: 'saba',
				displayName: 'さば',
				value: 73,
				timestampMs: 1000,
				assignedSlot: 'p1',
				assignedPlayerName: 'さば'
			},
			p2Roll: {
				messageId: '2',
				userId: 'u2',
				username: 'runa',
				displayName: 'るな',
				value: 21,
				timestampMs: 1001,
				assignedSlot: 'p2',
				assignedPlayerName: 'るな'
			},
			unmatched: [],
			updatedAtMs: 1001
		};

		applyBeatKhanaOverlayToState(
			state,
			{
				match: {
					guid: 'match-1',
					side1TeamGuid: 't1',
					teams: [
						{ teamGuid: 't1', teamIndex: 0, team: { guid: 't1', name: 'さば', seed: 1 } },
						{ teamGuid: 't2', teamIndex: 1, team: { guid: 't2', name: 'るな', seed: 2 } }
					],
					results: { picksBans: [{ type: 'decideTeams', teamGuid: 't1' }] }
				}
			},
			rolls
		);

		assert.equal(state.lastSideSelectEvent?.p1Roll, 73);
		assert.equal(state.lastSideSelectEvent?.p2Roll, 21);
		assert.equal(state.lastSideSelectEvent?.rollWinnerSlot, 'p1');
	});

	it('extracts Team 1 from decideTeams actionerGuid when match.side1TeamGuid is null, swaps players, and fires SideSelectEvent', () => {
		const state = createDefaultState();
		const baseMatch = {
			guid: 'match-bk-real',
			side1TeamGuid: null,
			teams: [
				{ teamGuid: 'team-a', teamIndex: 0, team: { guid: 'team-a', name: 'PlayerA', seed: 1 } },
				{ teamGuid: 'team-b', teamIndex: 1, team: { guid: 'team-b', name: 'PlayerB', seed: 2 } }
			],
			picksBans: []
		};

		// Initial match load before decideTeams
		applyBeatKhanaOverlayToState(state, { match: baseMatch });
		assert.equal(state.p1.name, 'PlayerA');
		assert.equal(state.p2.name, 'PlayerB');
		assert.equal(state.lastSideSelectEvent, null);

		// Coordinator picks PlayerB as Team 1 (BeatKhana leaves match.side1TeamGuid null and adds decideTeams)
		applyBeatKhanaOverlayToState(state, {
			match: {
				...baseMatch,
				picksBans: [
					{
						guid: 'pb-1',
						actionType: 'decideTeams',
						actionerGuid: 'team-b',
						flowOrder: 1,
						actioner: { guid: 'team-b', name: 'PlayerB' }
					}
				]
			}
		});

		assert.equal(state.p1.name, 'PlayerB');
		assert.equal(state.p2.name, 'PlayerA');
		assert.equal(state.lastSideSelectEvent?.seq, 1);
		assert.equal(state.lastSideSelectEvent?.winnerSlot, 'p1');
		assert.equal(state.lastSideSelectEvent?.p1Name, 'PlayerB');
		assert.equal(state.lastSideSelectEvent?.p2Name, 'PlayerA');

		// Even if operator had manually swapped sides earlier, a new BeatKhana Team 1 choice puts Team 1 on the left (P1)
		state.beatkhana.swapSides = true;
		applyBeatKhanaOverlayToState(state, {
			match: {
				...baseMatch,
				picksBans: [
					{
						guid: 'pb-2',
						actionType: 'decideTeams',
						actionerGuid: 'team-a',
						flowOrder: 2,
						actioner: { guid: 'team-a', name: 'PlayerA' }
					}
				]
			}
		});
		assert.equal(state.beatkhana.swapSides, false);
		assert.equal(state.p1.name, 'PlayerA');
		assert.equal(state.p2.name, 'PlayerB');
		assert.equal(state.lastSideSelectEvent?.seq, 2);
		assert.equal(state.lastSideSelectEvent?.winnerSlot, 'p1');
	});
});

describe('Spotify URI, corner layout & formatting invariants', () => {
	it('enforces Spotify redirect URI security rules', () => {
		assert.equal(validateSpotifyRedirectUri('http://127.0.0.1:3000/api/spotify/callback').ok, true);
		assert.equal(validateSpotifyRedirectUri('https://overlay.patsanmck.dpdns.org/api/spotify/callback').ok, true);
		assert.equal(validateSpotifyRedirectUri('http://localhost:3000/api/spotify/callback').ok, false);
		assert.equal(validateSpotifyRedirectUri('http://overlay.patsanmck.dpdns.org/api/spotify/callback').ok, false);
		assert.equal(
			suggestSpotifyRedirectUri(null, new URL('https://127.0.0.1:3000/control')),
			'http://127.0.0.1:3000/api/spotify/callback'
		);
		assert.equal(
			suggestSpotifyRedirectUri(null, new URL('http://overlay.patsanmck.dpdns.org/control')),
			'https://overlay.patsanmck.dpdns.org/api/spotify/callback'
		);
	});

	it('normalizes corner layouts and formats durations/difficulties cleanly', () => {
		const layouts = normalizeCornerLayouts(
			{ waiting: { position: 'top-center', offsetX: Number.NaN, offsetY: 40.6 } },
			['waiting'],
			'bottom-left'
		);
		assert.deepEqual(layouts.waiting, { position: 'top-center', offsetX: 0, offsetY: 41 });
		assert.equal(getCornerAlignMode('top-center'), 'center');
		assert.match(getCornerPositionStyle(layouts.waiting), /translateX\(calc\(-50% \+ 0px\)\)/);
		assert.equal(formatDuration(125), '2:05');
		assert.equal(formatDurationMs(61000), '1:01');
		assert.equal(formatDifficulty('ExpertPlus'), 'Expert+');
		for (const sc of CORNER_OVERLAY_SCENES) {
			const spot = getFixedCasterSpot(sc);
			assert.ok(spot.label.length > 0 && Number.isFinite(spot.offsetX) && Number.isFinite(spot.offsetY));
		}
	});
});

describe('Preview streaming range & matcher invariants', () => {
	it('caps open-ended byte ranges while honoring closed and suffix ranges', () => {
		const total = 100 * 1024 * 1024;
		assert.deepEqual(parseByteRange(null, total), { kind: 'none' });
		assert.deepEqual(parseByteRange('bytes=0-', total), {
			kind: 'range',
			start: 0,
			end: OPEN_ENDED_CHUNK_BYTES - 1
		});
		assert.deepEqual(parseByteRange('bytes=0-1023', total), {
			kind: 'range',
			start: 0,
			end: 1023
		});
		assert.deepEqual(parseByteRange('bytes=-4096', total), {
			kind: 'range',
			start: total - 4096,
			end: total - 1
		});
		assert.deepEqual(parseByteRange(`bytes=${total}-`, total), { kind: 'unsatisfiable' });
		assert.deepEqual(parseByteRange('bytes=500-100', total), { kind: 'unsatisfiable' });
	});

	it('resolves preview videos with manual, explicit, and key/hash/title precedence', () => {
		const files = [
			{ filename: '4f0fb.mp4', url: '/previews/4f0fb.mp4?v=1', sizeBytes: 1000 },
			{ filename: 'custom.mp4', url: '/previews/custom.mp4?v=2', sizeBytes: 2000 }
		];
		const state = createDefaultState();
		state.maps = [
			{
				...state.maps[0],
				id: 'm1',
				key: '4f0fb',
				hash: 'abc123',
				songName: 'Test Song',
				previewFile: ''
			}
		];
		state.preview.mapId = 'm1';
		state.preview.manualFile = '';
		state.preview.forceBlack = false;

		assert.equal(resolvePreviewFile(state, files)?.filename, '4f0fb.mp4');
		state.maps[0].previewFile = 'custom.mp4';
		assert.equal(resolvePreviewFile(state, files)?.filename, 'custom.mp4');
		state.preview.manualFile = '4f0fb.mp4';
		assert.equal(resolvePreviewFile(state, files)?.filename, '4f0fb.mp4');
		state.preview.forceBlack = true;
		assert.equal(resolvePreviewFile(state, files), null);
	});
});

describe('BeatKhana replay count, replay call event, and break/timeout invariants', () => {
	it('syncs per-player replaysRemaining, fires ReplayCallEvent once, and syncs/clears BeatKhana timeouts', () => {
		const state = createDefaultState();
		const baseMatch = {
			guid: 'match-rpl-bt',
			matchType: 'Quarterfinals',
			maxScore: 3,
			teams: [
				{
					teamGuid: 'team-a',
					teamIndex: 0,
					points: 1,
					replaysRemaining: 1,
					replaysUsed: 0,
					team: { guid: 'team-a', isSolo: true, name: 'Alpha', captain: { guid: 'u-a', name: 'Alpha' } }
				},
				{
					teamGuid: 'team-b',
					teamIndex: 1,
					points: 1,
					replaysRemaining: 1,
					replaysUsed: 0,
					team: { guid: 'team-b', isSolo: true, name: 'Beta', captain: { guid: 'u-b', name: 'Beta' } }
				}
			],
			picksBans: [],
			results: { scores: [] }
		};

		// Initial match snapshot: replays synced, no replay animation fired on join
		applyBeatKhanaOverlayToState(state, { match: baseMatch, detail: { operations: { timeout: null } } });
		assert.equal(state.p1.replaysRemaining, 1);
		assert.equal(state.p1.replaysMax, 1);
		assert.equal(state.p2.replaysRemaining, 1);
		assert.equal(state.lastReplayCallEvent, null);
		assert.equal(state.breakTimeout.active, false);

		// Same-match replay call by team-b -> decrements replaysRemaining and fires ReplayCallEvent once
		const replayPayload = {
			match: {
				...baseMatch,
				teams: [
					baseMatch.teams[0],
					{ ...baseMatch.teams[1], replaysRemaining: 0, replaysUsed: 1 }
				],
				results: {
					scores: [
						{
							mapGuid: state.activeMapId,
							teamGuid: 'team-a',
							score: 850000,
							accuracy: 0.965,
							isCallingReplay: false,
							createdAt: '2026-12-01T10:00:00Z'
						},
						{
							mapGuid: state.activeMapId,
							teamGuid: 'team-b',
							score: 820000,
							accuracy: 0.941,
							isCallingReplay: true,
							createdAt: '2026-12-01T10:00:01Z'
						}
					]
				}
			},
			notice: { kind: 'replay', teamGuid: 'team-b', mapGuid: state.activeMapId }
		};
		applyBeatKhanaOverlayToState(state, replayPayload);
		assert.equal(state.p2.replaysRemaining, 0);
		assert.equal(state.p2.replaysMax, 1);
		assert.equal(state.lastReplayCallEvent?.seq, 1);
		assert.equal(state.lastReplayCallEvent?.callerSlot, 'p2');
		assert.equal(state.lastReplayCallEvent?.callerName, 'Beta');
		assert.equal(state.lastReplayCallEvent?.toBeatScore, 850000);

		// Duplicate snapshot does not re-trigger the animation
		applyBeatKhanaOverlayToState(state, replayPayload);
		assert.equal(state.lastReplayCallEvent?.seq, 1);

		// BeatKhana 5-minute team timeout arrives with serverTime clock-skew correction
		const nowIso = new Date().toISOString();
		const endsIso = new Date(Date.now() + 300_000).toISOString();
		applyBeatKhanaOverlayToState(state, {
			match: baseMatch,
			detail: {
				operations: {
					serverTime: nowIso,
					timeout: {
						guid: 'to-123',
						kind: 'team',
						teamGuid: 'team-a',
						durationSeconds: 300,
						startedAt: nowIso,
						endsAt: endsIso
					}
				}
			}
		});
		assert.equal(state.breakTimeout.active, true);
		assert.equal(state.breakTimeout.guid, 'to-123');
		assert.equal(state.breakTimeout.kind, 'team');
		assert.equal(state.breakTimeout.callerSlot, 'p1');
		assert.equal(state.breakTimeout.callerName, 'Alpha');
		assert.equal(state.breakTimeout.durationSeconds, 300);
		assert.equal(state.breakTimeout.source, 'beatkhana');

		// BeatKhana ends timeout early -> overlay break clears cleanly
		applyBeatKhanaOverlayToState(state, {
			match: baseMatch,
			detail: { operations: { serverTime: nowIso, timeout: null } },
			notice: { kind: 'timeoutEnded' }
		});
		assert.equal(state.breakTimeout.active, false);
		assert.equal(state.breakTimeout.guid, null);

		// Local open-ended technical break is NOT synced from or cleared by BeatKhana updates
		state.breakTimeout = {
			active: true,
			guid: 'local-tech-1',
			kind: 'technical',
			callerSlot: null,
			callerName: 'Technical Break',
			callerAvatar: '/saba-mark-white.png',
			durationSeconds: 0,
			startedAtMs: Date.now(),
			endsAtMs: null,
			source: 'manual',
			calledByName: 'Operator'
		};
		applyBeatKhanaOverlayToState(state, {
			match: baseMatch,
			detail: {
				operations: {
					serverTime: nowIso,
					timeout: {
						guid: 'bk-tech-ignored',
						kind: 'technical',
						teamGuid: null,
						durationSeconds: 300,
						startedAt: nowIso,
						endsAt: endsIso
					}
				}
			}
		});
		assert.equal(state.breakTimeout.active, true);
		assert.equal(state.breakTimeout.guid, 'local-tech-1');
		assert.equal(state.breakTimeout.endsAtMs, null);

		applyBeatKhanaOverlayToState(state, {
			match: baseMatch,
			detail: { operations: { serverTime: nowIso, timeout: null } }
		});
		assert.equal(state.breakTimeout.active, true);
		assert.equal(state.breakTimeout.guid, 'local-tech-1');
	});
});
