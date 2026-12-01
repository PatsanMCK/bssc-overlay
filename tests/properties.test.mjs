import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { forAll, registerSvelteKitLibHooks } from './prop.mjs';

registerSvelteKitLibHooks();

const { cloneQualifiersMaps, createDefaultState } = await import('../src/lib/defaultState.ts');
const { normalizeState, stripSecrets } = await import('../src/lib/stateNormalize.ts');
const { BEAT_SABER_MODIFIERS, toggleModifierList } = await import('../src/lib/modifiers.ts');
const {
	collectNumericIds,
	finiteNonNeg,
	formatAcc,
	formatDifficulty,
	formatDuration,
	formatDurationMs,
	formatScore,
	normalizeAccuracy
} = await import('../src/lib/format.ts');
const {
	VALID_CORNER_POSITIONS,
	getCornerPositionStyle,
	normalizeCornerLayouts,
	resolveCornerLayoutForScene
} = await import('../src/lib/cornerLayout.ts');
const { getCasterDockBay, getCornerCasters, getVisibleCasters, shouldShowCastersDock } =
	await import('../src/lib/casters.ts');
const { parseByteRange, resolvePreviewFile } = await import('../src/lib/previewMedia.ts');
const {
	canApplyStepToMap,
	computeSyncedFlowStepIndex,
	createDraftFlowFromPreset,
	parseBeatKhanaFlowSteps
} = await import('../src/lib/draftFlows.ts');
const {
	applyBeatKhanaOverlayToState,
	buildPlayedResultsFromBeatKhana,
	detectBeatKhanaReplay,
	extractSide1TeamGuid,
	groupScoreRounds,
	normalizeDiff,
	parseMatchStartTimeMs,
	parseRealtimeScore,
	resolveMatchSides,
	resolveSideSelectRolls
} = await import('../src/lib/services/beatkhanaProcessor.ts');
const { isDisallowedHost, validateBeatKhanaApiUrl } = await import('../src/lib/server/security.ts');
const { isAllowedSameOriginHeaders, parseRetryAfterSec } = await import(
	'../src/lib/server/jsonConfigStore.mjs'
);
const { extractRollValue, isRollBotMessage } = await import(
	'../src/lib/server/discordRollWatcher.mjs'
);
const { validateSpotifyRedirectUri } = await import('../src/lib/server/spotifyService.mjs');
const { attachOverlayWebSocket } = await import('../src/lib/server/wsBridge.mjs');

describe('Property tests: Default state, normalization & secret stripping', () => {
	it('createDefaultState() produces fully isolated mutable copies', () => {
		forAll(
			100,
			0x1001,
			(r) => ({ mapIdx: r.int(0, 7), mod: r.pick(['NF', 'FS', 'DA', 'GN']), scene: r.pick(['waiting', 'gameplay']) }),
			({ mapIdx, mod, scene }) => {
				const a = createDefaultState();
				const b = createDefaultState();
				a.maps[mapIdx % a.maps.length].modifiers.push(mod);
				a.casters.cornerScenes.push(scene);
				a.spotify.cornerScenes.push(scene);
				a.draftFlow.steps.push({ actor: 'p1', action: 'ban' });
				assert.equal(b.maps[mapIdx % b.maps.length].modifiers.length, 0);
				assert.notEqual(a.maps[0], b.maps[0]);
				assert.notEqual(a.maps[0].modifiers, b.maps[0].modifiers);
				assert.deepEqual(cloneQualifiersMaps()[0].modifiers, []);
			}
		);
	});

	it('normalizeState() sanitizes arbitrary partial or corrupt payloads into valid invariants', () => {
		const validScenes = new Set(['waiting', 'picksbans', 'preview', 'gameplay', 'mapend', 'matchend', 'casters']);
		forAll(
			200,
			0x1002,
			(r) => ({
				scene: r.pick(['waiting', 'gameplay', 'bogus', '', null, 123]),
				bestOf: r.weirdNumber(),
				p1ReplaysMax: r.weirdNumber(),
				p1ReplaysRem: r.weirdNumber(),
				p2ReplaysMax: r.weirdNumber(),
				p2ReplaysRem: r.weirdNumber(),
				nullMaps: r.bool(0.4),
				nullHistory: r.bool(0.4),
				spotifyPos: r.pick([...VALID_CORNER_POSITIONS, 'invalid-corner', null])
			}),
			(s) => {
				const raw = {
					scene: s.scene,
					bestOf: s.bestOf,
					p1: { replaysMax: s.p1ReplaysMax, replaysRemaining: s.p1ReplaysRem },
					p2: { replaysMax: s.p2ReplaysMax, replaysRemaining: s.p2ReplaysRem },
					maps: s.nullMaps ? [null, undefined, { id: 'm1', songName: 'S', modifiers: null }] : undefined,
					mapEnd: { currentResult: null, history: s.nullHistory ? [null, { mapId: 'x', p1: null }] : undefined },
					spotify: { cornerPosition: s.spotifyPos }
				};
				const out = normalizeState(raw);
				assert.ok(validScenes.has(out.scene));
				assert.ok(Number.isInteger(out.bestOf) && out.bestOf >= 1);
				assert.ok(out.p1.replaysMax >= 1 && out.p1.replaysRemaining >= 0 && out.p1.replaysRemaining <= out.p1.replaysMax);
				assert.ok(out.p2.replaysMax >= 1 && out.p2.replaysRemaining >= 0 && out.p2.replaysRemaining <= out.p2.replaysMax);
				assert.ok(out.maps.every((m) => m && typeof m === 'object' && Array.isArray(m.modifiers)));
				assert.ok(out.mapEnd.history.every((h) => h && Array.isArray(h.modifiers)));
				assert.ok(VALID_CORNER_POSITIONS.includes(out.spotify.cornerPosition));
			}
		);
	});

	it('stripSecrets() clears all raw secrets while preserving explicit false flags', () => {
		forAll(
			150,
			0x1003,
			(r) => ({
				authToken: r.bool() ? `bk_${r.hex(16)}` : '',
				refreshToken: r.bool() ? `rt_${r.hex(16)}` : '',
				oauthClientSecret: r.bool() ? `sec_${r.hex(16)}` : '',
				hasAuthToken: r.pick([true, false, undefined]),
				hasClientSecret: r.pick([true, false, undefined])
			}),
			(bk) => {
				const st = createDefaultState();
				Object.assign(st.beatkhana, bk);
				const clean = stripSecrets(st);
				assert.equal(clean.beatkhana.authToken, '');
				assert.equal(clean.beatkhana.refreshToken, '');
				assert.equal(clean.beatkhana.oauthClientSecret, '');
				if (bk.hasAuthToken === false) assert.equal(clean.beatkhana.hasAuthToken, false);
				if (bk.hasClientSecret === false) assert.equal(clean.beatkhana.hasClientSecret, false);
				if (bk.authToken && bk.hasAuthToken !== false) assert.equal(clean.beatkhana.hasAuthToken, true);
				if (bk.oauthClientSecret && bk.hasClientSecret !== false) assert.equal(clean.beatkhana.hasClientSecret, true);
			}
		);
	});
});

describe('Property tests: Modifiers, formatting, corner layout & casters', () => {
	const SPEED = new Set(['SS', 'FS', 'SF']);
	const ARROWS = new Set(['DA', 'GN', 'NA']);
	const FAIL = new Set(['NF', 'IF']);
	const ALL_CODES = BEAT_SABER_MODIFIERS.map((m) => m.code);

	it('toggleModifierList() enforces mutual exclusion across speed/arrows/fail groups, case-insensitive uniqueness, and involution', () => {
		forAll(
			300,
			0x2001,
			(r) => ({
				seq: Array.from({ length: r.int(1, 12) }, () => {
					const c = r.pick(ALL_CODES);
					return r.bool(0.3) ? c.toLowerCase() : c;
				}),
				extra: r.pick(ALL_CODES)
			}),
			({ seq, extra }) => {
				let cur = [];
				for (const code of seq) {
					const before = [...cur];
					const next = toggleModifierList(cur, code);
					assert.deepEqual(cur, before, 'input array must not be mutated');
					cur = next;

					const upper = cur.map((x) => x.toUpperCase());
					assert.equal(new Set(upper).size, upper.length, 'no case-insensitive duplicates');
					assert.ok(upper.filter((x) => SPEED.has(x)).length <= 1, 'at most 1 speed mod');
					assert.ok(upper.filter((x) => ARROWS.has(x)).length <= 1, 'at most 1 arrow mod');
					assert.ok(upper.filter((x) => FAIL.has(x)).length <= 1, 'at most 1 fail mod');
				}
				// Involution as a Set when extra does not conflict with an active group member
				const meta = BEAT_SABER_MODIFIERS.find((m) => m.code === extra);
				const hasSameGroupOther =
					meta?.group &&
					cur.some((c) => c !== extra && BEAT_SABER_MODIFIERS.find((m) => m.code === c)?.group === meta.group);
				if (!hasSameGroupOther) {
					const twice = toggleModifierList(toggleModifierList(cur, extra), extra);
					assert.deepEqual(new Set(twice), new Set(cur));
				}
			}
		);
	});

	it('format helpers are total over NaN/Infinity/negative inputs and never emit NaN or Infinity', () => {
		forAll(
			250,
			0x2002,
			(r) => ({ a: r.weirdNumber(), b: r.weirdNumber(), diff: r.pick(['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus', '']) }),
			({ a, b, diff }) => {
				for (const out of [formatDuration(a), formatDurationMs(a), formatAcc(a), formatScore(a), formatDifficulty(diff)]) {
					assert.equal(typeof out, 'string');
					assert.ok(!out.includes('NaN'), `emitted NaN: ${out}`);
					assert.ok(!out.includes('Infinity'), `emitted Infinity: ${out}`);
				}
				const acc = normalizeAccuracy(a);
				assert.ok(Number.isFinite(acc) && acc >= 0 && acc <= 100);
				assert.ok(Number.isFinite(finiteNonNeg(a)) && finiteNonNeg(a) >= 0);
				const ids = collectNumericIds(String(a), [String(b), '76561198000000001', '76561198000000001', 'abc']);
				assert.ok(ids.every((id) => /^\d+$/.test(id)));
				assert.equal(new Set(ids).size, ids.length);
			}
		);
	});

	it('normalizeCornerLayouts and resolveCornerLayoutForScene agree on NaN offsets and produce finite CSS', () => {
		const scenes = ['waiting', 'picksbans', 'preview', 'gameplay', 'mapend', 'matchend', 'casters'];
		forAll(
			200,
			0x2003,
			(r) => ({
				scene: r.pick(scenes),
				rawPos: r.pick(VALID_CORNER_POSITIONS),
				fallbackPos: r.pick(VALID_CORNER_POSITIONS),
				offsetX: r.weirdNumber(),
				offsetY: r.weirdNumber()
			}),
			({ scene, rawPos, fallbackPos, offsetX, offsetY }) => {
				const rawLayouts = { [scene]: { position: rawPos, offsetX, offsetY } };
				const normalized = normalizeCornerLayouts(rawLayouts, scenes, fallbackPos, 128);
				const resolved = resolveCornerLayoutForScene(
					{ cornerPosition: fallbackPos, cornerLayouts: rawLayouts },
					scene,
					fallbackPos,
					128
				);
				assert.deepEqual(resolved, normalized[scene]);
				const css = getCornerPositionStyle(resolved);
				assert.ok(!css.includes('NaN') && !css.includes('Infinity'), `bad CSS: ${css}`);
			}
		);
	});

	it('getVisibleCasters & getCornerCasters deduplicate IDs, honor exclusions, and cap corner count at 2', () => {
		forAll(
			200,
			0x2004,
			(r) => {
				const pool = Array.from({ length: r.int(0, 6) }, (_, i) => `u${i}`);
				const members = Array.from({ length: r.int(0, 10) }, () => {
					const id = pool.length ? r.pick(pool) : 'u0';
					return { id, displayName: `Caster ${id}`, avatarUrl: '', speaking: r.bool(), selfMute: false, serverMute: false };
				});
				const excludedUserIds = pool.filter(() => r.bool(0.3));
				const slot1UserId = pool.length && r.bool() ? r.pick(pool) : null;
				const slot2UserId = pool.length && r.bool() ? r.pick(pool) : null;
				return { members, excludedUserIds, slot1UserId, slot2UserId };
			},
			({ members, excludedUserIds, slot1UserId, slot2UserId }) => {
				const cfg = { cornerEnabled: true, cornerScenes: ['waiting'], excludedUserIds, slot1UserId, slot2UserId, headline: '', subtitle: '' };
				const live = { members };
				const vis = getVisibleCasters(live, cfg);
				const visIds = vis.map((m) => m.id);
				assert.equal(new Set(visIds).size, visIds.length, 'unique caster IDs');
				for (const id of excludedUserIds) {
					assert.ok(!visIds.includes(id), `excluded caster ${id} leaked`);
				}
				const corner = getCornerCasters(live, cfg);
				assert.ok(corner.length <= 2);
				assert.equal(new Set(corner.map((c) => c.id)).size, corner.length);
				assert.equal(shouldShowCastersDock(live, cfg, 'casters'), false);
				assert.equal(shouldShowCastersDock(live, cfg, 'waiting'), corner.length > 0);
				assert.equal(shouldShowCastersDock(live, cfg, 'gameplay'), false);
				assert.ok(getCasterDockBay('waiting').label.length > 0);
			}
		);
	});
});

describe('Property tests: Preview streaming ranges & strict matcher precedence (13df638, aa5c409)', () => {
	it('parseByteRange() guarantees valid bounds and caps open-ended & suffix ranges', () => {
		forAll(
			400,
			0x3001,
			(r) => {
				const total = r.bool(0.15) ? r.pick([0, -10, NaN, Infinity]) : r.int(1, 100_000_000);
				const cap = r.bool(0.1) ? r.pick([0, -1, NaN]) : r.int(1024, 8_000_000);
				const kind = r.int(0, 5);
				let header = '';
				if (kind === 0) header = `bytes=${r.int(0, Math.max(0, Number.isFinite(total) ? total : 100))}-`;
				else if (kind === 1) header = `bytes=-${r.int(0, 50_000_000)}`;
				else if (kind === 2) header = `bytes=${r.int(0, 100_000_000)}-${r.int(0, 100_000_000)}`;
				else if (kind === 3) header = `bytes=0-10, 20-30`;
				else if (kind === 4) header = `items=0-10`;
				else header = `bytes=abc-def`;
				return { total, cap, header, kind };
			},
			({ total, cap, header, kind }) => {
				const res = parseByteRange(header, total, cap);
				if (kind >= 3) {
					assert.equal(res.kind, 'none');
					return;
				}
				if (!Number.isFinite(total) || total <= 0) {
					assert.equal(res.kind, 'unsatisfiable');
					return;
				}
				if (res.kind !== 'range') return;
				assert.ok(Number.isInteger(res.start) && Number.isInteger(res.end));
				assert.ok(res.start >= 0 && res.start <= res.end && res.end < total);
				if (kind === 0 || kind === 1) {
					const effectiveCap = Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : 4 * 1024 * 1024;
					assert.ok(res.end - res.start + 1 <= effectiveCap, 'open-ended/suffix chunk exceeded cap');
				}
			}
		);
	});

	it('resolvePreviewFile() obeys strict precedence manual > previewFile > key > hash > songName regardless of order', () => {
		forAll(
			200,
			0x3002,
			(r) => {
				const key = r.hex(5);
				const hash = r.hex(40).toUpperCase();
				const songName = `Song ${r.str(6)}`;
				const files = r.shuffle([
					{ filename: `${songName}.mp4`, basename: songName, url: `/previews/${songName}.mp4`, sizeBytes: 100 },
					{ filename: `${hash.toLowerCase()}.mp4`, basename: hash.toLowerCase(), url: `/previews/${hash}.mp4`, sizeBytes: 100 },
					{ filename: `${key}.mp4`, basename: key, url: `/previews/${key}.mp4`, sizeBytes: 100 },
					{ filename: 'explicit.mp4', basename: 'explicit', url: '/previews/explicit.mp4', sizeBytes: 100 },
					{ filename: 'manual.mp4', basename: 'manual', url: '/previews/manual.mp4', sizeBytes: 100 }
				]);
				return {
					files,
					map: { id: hash, hash, key, songName, previewFile: r.bool() ? 'explicit.mp4' : null },
					manualFile: r.bool() ? 'manual.mp4' : null,
					includeKey: r.bool(),
					includeHash: r.bool()
				};
			},
			({ files, map, manualFile, includeKey, includeHash }) => {
				const filtered = files.filter((f) => {
					if (!includeKey && f.basename === map.key) return false;
					if (!includeHash && f.basename === map.hash.toLowerCase()) return false;
					return true;
				});
				const chosen = resolvePreviewFile(
					{
						maps: [map],
						activeMapId: map.id,
						preview: {
							mapId: map.id,
							manualFile,
							forceBlack: false,
							playing: true,
							muted: false,
							volume: 1,
							showHud: true,
							blurAfterSeconds: 0,
							forceShowcase: false,
							restartToken: 0
						}
					},
					filtered
				);
				assert.ok(chosen);
				if (manualFile) assert.equal(chosen.filename, 'manual.mp4');
				else if (map.previewFile) assert.equal(chosen.filename, 'explicit.mp4');
				else if (includeKey) assert.equal(chosen.filename, `${map.key}.mp4`);
				else if (includeHash) assert.equal(chosen.filename, `${map.hash.toLowerCase()}.mp4`);
				else assert.equal(chosen.filename, `${map.songName}.mp4`);
			}
		);
	});
});

describe('Property tests: Draft flows & BeatKhana! flow sync (1ace390, 5a2b9da, 1f64bd2, e0393ee)', () => {
	it('parseBeatKhanaFlowSteps() honors clearMaps, play-gating for pwp/plp, and no double-flip under swapStaticSides', () => {
		forAll(
			200,
			0x4001,
			(r) => {
				const prefix = Array.from({ length: r.int(0, 4) }, () => r.pick(['s1b', 's2b', 's1p', 's2p']));
				const hasClear = r.bool();
				const body = ['s1b', 's2b', 's1p', 'play', 'pwp', 'play', 'plp', 'tbSet'];
				const rawFlow = hasClear ? [...prefix, 'clearMaps', ...body] : body;
				const winner1 = r.pick(['p1', 'p2', null]);
				const winner2 = r.pick(['p1', 'p2', null]);
				const swapStaticSides = r.bool();
				return { rawFlow, winner1, winner2, swapStaticSides };
			},
			({ rawFlow, winner1, winner2, swapStaticSides }) => {
				const playedWinners = [winner1, winner2].filter(Boolean);
				const steps = parseBeatKhanaFlowSteps(rawFlow, undefined, playedWinners, swapStaticSides);
				assert.equal(steps.length, 6);
				// Static tokens flip with swapStaticSides
				assert.equal(steps[0].actor, swapStaticSides ? 'p2' : 'p1');
				assert.equal(steps[1].actor, swapStaticSides ? 'p1' : 'p2');
				assert.equal(steps[2].actor, swapStaticSides ? 'p2' : 'p1');
				// Dynamic pwp/plp stay anchored to playedWinners regardless of swapStaticSides
				if (playedWinners[0]) {
					assert.equal(steps[3].actor, playedWinners[0]);
				} else {
					assert.equal(steps[3].actor, null);
				}
				if (playedWinners[1]) {
					assert.equal(steps[4].actor, playedWinners[1] === 'p1' ? 'p2' : 'p1');
				} else {
					assert.equal(steps[4].actor, null);
				}
				assert.equal(steps[5].action, 'tiebreaker');
			}
		);
	});

	it('canApplyStepToMap() enforces protect/ban/pick/tiebreaker eligibility invariants', () => {
		const statuses = ['available', 'picked', 'banned', 'tiebreaker'];
		const actors = ['p1', 'p2', null];
		const actions = ['protect', 'ban', 'pick', 'tiebreaker'];
		forAll(
			200,
			0x4002,
			(r) => ({
				step: { action: r.pick(actions), actor: r.pick(['p1', 'p2']) },
				map: { status: r.pick(statuses), protectedBy: r.pick(actors) }
			}),
			({ step, map }) => {
				const res = canApplyStepToMap(step, map);
				if (step.action === 'protect') {
					const expected = (map.status === 'available' || map.status === 'picked') && map.protectedBy === null;
					assert.equal(res.ok, expected);
				} else if (step.action === 'ban') {
					assert.equal(res.ok, map.status === 'available' && map.protectedBy === null);
				} else {
					assert.equal(res.ok, map.status === 'available');
				}
			}
		);
	});

	it('computeSyncedFlowStepIndex() holds on incomplete manual protects and stays within [0, steps.length]', () => {
		forAll(
			200,
			0x4003,
			(r) => ({
				protectedCount: r.int(0, 2),
				bkActionCount: r.int(0, 12),
				manualProtectsDone: r.bool()
			}),
			({ protectedCount, bkActionCount, manualProtectsDone }) => {
				const flow = {
					...createDraftFlowFromPreset('bo5-1p-2b-4p-tb'),
					bkMapActionCount: bkActionCount,
					manualProtectsDone
				};
				const maps = cloneQualifiersMaps();
				for (let i = 0; i < protectedCount; i++) maps[i].protectedBy = i === 0 ? 'p1' : 'p2';
				const idx = computeSyncedFlowStepIndex(flow, maps);
				assert.ok(idx >= 0 && idx <= flow.steps.length);
				if (!manualProtectsDone && protectedCount < 2) {
					assert.equal(idx, protectedCount);
				} else {
					assert.equal(idx, Math.min(flow.steps.length, 2 + bkActionCount));
				}
			}
		);
	});
});

describe('Property tests: BeatKhana! processor, replays, breaks & realtime telemetry (e4669d9, cec62c5, 22a8631, f075170, aebe0e6)', () => {
	it('parseMatchStartTimeMs() accepts ISO and valid Unix sec/ms while rejecting short bare numbers', () => {
		forAll(
			250,
			0x5001,
			(r) => ({
				sec: r.int(1_600_000_000, 1_900_000_000),
				shortNum: r.int(0, 99_999_999)
			}),
			({ sec, shortNum }) => {
				const ms = sec * 1000;
				assert.equal(parseMatchStartTimeMs(sec), ms);
				assert.equal(parseMatchStartTimeMs(String(sec)), ms);
				assert.equal(parseMatchStartTimeMs(ms), ms);
				assert.equal(parseMatchStartTimeMs(String(ms)), ms);
				assert.equal(parseMatchStartTimeMs(new Date(ms).toISOString()), ms);
				assert.equal(parseMatchStartTimeMs(shortNum), null);
				assert.equal(parseMatchStartTimeMs(String(shortNum)), null);
				assert.equal(parseMatchStartTimeMs(NaN), null);
			}
		);
	});

	it('normalizeDiff() maps numeric & string diffs safely and never throws', () => {
		const valid = new Set(['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus']);
		forAll(
			150,
			0x5002,
			(r) => r.pick([0, 1, 2, 3, 4, 5, 7, 9, -1, 1.5, NaN, 'Easy', 'expert+', 'ExpertPlus', 'hard', null, {}]),
			(raw) => {
				const out = normalizeDiff(raw);
				assert.ok(valid.has(out));
				if (raw === 0) assert.equal(out, 'Easy');
				if (raw === 4 || raw === 9 || raw === 'expert+') assert.equal(out, 'ExpertPlus');
				if (raw === 7) assert.equal(out, 'Expert');
				if (raw === -1 || raw === 1.5) assert.equal(out, 'ExpertPlus');
			}
		);
	});

	it('extractSide1TeamGuid() respects clearMaps and latest decideTeams, and swapSides is an involution', () => {
		forAll(
			200,
			0x5003,
			(r) => {
				const t1 = `team-${r.hex(6)}`;
				const t2 = `team-${r.hex(6)}`;
				const staleSide1 = r.bool() ? t1 : t2;
				const latestChooser = r.pick([t1, t2]);
				const hasClear = r.bool();
				return { t1, t2, staleSide1, latestChooser, hasClear };
			},
			({ t1, t2, staleSide1, latestChooser, hasClear }) => {
				const match = {
					side1TeamGuid: staleSide1,
					teams: [
						{ teamGuid: t1, teamIndex: 0, points: 1, team: { guid: t1, name: 'Alpha', isSolo: true, captain: { guid: 'u1', username: 'Alpha' } } },
						{ teamGuid: t2, teamIndex: 1, points: 2, team: { guid: t2, name: 'Beta', isSolo: true, captain: { guid: 'u2', username: 'Beta' } } }
					],
					picksBans: [
						{ actionType: 'decideTeams', actionerGuid: staleSide1, flowOrder: 1 },
						...(hasClear ? [{ actionType: 'clearMaps', flowOrder: 2 }] : []),
						{ actionType: 'decideTeams', actionerGuid: latestChooser, flowOrder: 3 },
						{ actionType: 'decideTeams', actionerGuid: 'ignored-pending', isPending: true, flowOrder: 4 }
					]
				};
				assert.equal(extractSide1TeamGuid(match), latestChooser);

				const resolved = resolveMatchSides(match);
				assert.equal(resolved.side1?.teamGuid, latestChooser);
				assert.equal(resolved.side2?.teamGuid, latestChooser === t1 ? t2 : t1);
				const other = resolveMatchSides(match, latestChooser === t1 ? t2 : t1);
				assert.equal(other.side1?.teamGuid, resolved.side2?.teamGuid);
				assert.equal(other.side2?.teamGuid, resolved.side1?.teamGuid);
			}
		);
	});

	it('groupScoreRounds() & buildPlayedResultsFromBeatKhana() keep >10s finishes together, split on repeat user, and exclude uncounted/replay rounds', () => {
		forAll(
			200,
			0x5004,
			(r) => ({
				gapSec: r.int(1, 55),
				p1Score1: r.int(100_000, 900_000),
				p2Score1: r.int(100_000, 900_000),
				p1Score2: r.int(100_000, 900_000),
				p2Score2: r.int(100_000, 900_000),
				replayFirstRound: r.bool()
			}),
			({ gapSec, p1Score1, p2Score1, p1Score2, p2Score2, replayFirstRound }) => {
				const t0 = 1_750_000_000_000;
				const side1 = { teamGuid: 't1', team: { captain: { guid: 'u1' } }, points: 0, replaysRemaining: 1, replaysUsed: 0, platformId: '', platformIds: [], platformSource: 'scoresaber', userGuids: ['u1'], discordIds: [], discordNames: [] };
				const side2 = { teamGuid: 't2', team: { captain: { guid: 'u2' } }, points: 0, replaysRemaining: 1, replaysUsed: 0, platformId: '', platformIds: [], platformSource: 'scoresaber', userGuids: ['u2'], discordIds: [], discordNames: [] };

				const scores = [
					{ mapGuid: 'm1', teamGuid: 't1', userGuid: 'u1', score: p1Score1, accuracy: 95, misses: 0, badCuts: 0, isCallingReplay: replayFirstRound, isCounted: !replayFirstRound, createdAt: t0 },
					{ mapGuid: 'm1', teamGuid: 't2', userGuid: 'u2', score: p2Score1, accuracy: 94, misses: 1, badCuts: 0, isCallingReplay: false, isCounted: !replayFirstRound, createdAt: t0 + gapSec * 1000 }
				];

				// Single round should NOT split when gap <= 55s and users are distinct
				assert.equal(groupScoreRounds(scores).length, 1);

				if (replayFirstRound) {
					// Add replay second round 5s later — same users MUST split into round 2
					scores.push(
						{ mapGuid: 'm1', teamGuid: 't1', userGuid: 'u1', score: p1Score2, accuracy: 96, misses: 0, badCuts: 0, isCallingReplay: false, isCounted: true, createdAt: t0 + (gapSec + 5) * 1000 },
						{ mapGuid: 'm1', teamGuid: 't2', userGuid: 'u2', score: p2Score2, accuracy: 95.5, misses: 0, badCuts: 0, isCallingReplay: false, isCounted: true, createdAt: t0 + (gapSec + 10) * 1000 }
					);
					assert.equal(groupScoreRounds(scores).length, 2);
				}

				const results = buildPlayedResultsFromBeatKhana(
					{ scores },
					cloneQualifiersMaps(),
					null,
					false,
					{ side1, side2, swapped: false }
				);
				assert.equal(results.length, 1);
				const expectedP1 = replayFirstRound ? p1Score2 : p1Score1;
				const expectedP2 = replayFirstRound ? p2Score2 : p2Score1;
				assert.equal(results[0].p1.score, expectedP1);
				assert.equal(results[0].p2.score, expectedP2);
			}
		);
	});

	it('detectBeatKhanaReplay() deduplicates per-user scores and produces finite bounds', () => {
		forAll(
			150,
			0x5005,
			(r) => ({ s1: r.weirdNumber(), s2: r.weirdNumber(), acc: r.weirdNumber() }),
			({ s1, s2, acc }) => {
				const side1 = { teamGuid: 't1', team: null, points: 0, replaysRemaining: 0, replaysUsed: 1, platformId: '', platformIds: [], platformSource: 'scoresaber', userGuids: ['u1'], discordIds: [], discordNames: [] };
				const side2 = { teamGuid: 't2', team: null, points: 0, replaysRemaining: 1, replaysUsed: 0, platformId: '', platformIds: [], platformSource: 'scoresaber', userGuids: ['u2'], discordIds: [], discordNames: [] };
				const res = detectBeatKhanaReplay(
					{
						scores: [
							{ mapGuid: 'm1', teamGuid: 't1', userGuid: 'u1', score: s1, accuracy: acc, isCallingReplay: true, createdAt: 1000 },
							{ mapGuid: 'm1', teamGuid: 't2', userGuid: 'u2', score: s2, accuracy: acc, isCallingReplay: false, createdAt: 1500 }
						]
					},
					null,
					false,
					{ side1, side2, swapped: false }
				);
				assert.equal(res.isReplay, true);
				assert.equal(res.replaySide, 'left');
				assert.ok(Number.isFinite(res.toBeatScore) && res.toBeatScore >= 0);
				assert.ok(Number.isFinite(res.toBeatAccuracy) && res.toBeatAccuracy >= 0 && res.toBeatAccuracy <= 100);

				// Once a subsequent non-replay round finishes on the same map, replay flag clears
				const afterReplay = detectBeatKhanaReplay(
					{
						scores: [
							{ mapGuid: 'm1', teamGuid: 't1', userGuid: 'u1', score: 400000, accuracy: 92, isCallingReplay: true, createdAt: 1000 },
							{ mapGuid: 'm1', teamGuid: 't2', userGuid: 'u2', score: 450000, accuracy: 94, isCallingReplay: false, createdAt: 1500 },
							{ mapGuid: 'm1', teamGuid: 't1', userGuid: 'u1', score: 480000, accuracy: 96, isCallingReplay: false, createdAt: 5000 }
						]
					},
					null,
					false,
					{ side1, side2, swapped: false }
				);
				assert.equal(afterReplay.isReplay, false);
			}
		);
	});

	it('resolveSideSelectRolls() guarantees P1 and P2 never claim the same roll entry', () => {
		forAll(
			200,
			0x5006,
			(r) => {
				const sameName = r.bool(0.3);
				const name1 = r.pick(['さば', 'プレイヤー1', 'Alice', 'P_1']);
				const name2 = sameName ? name1 : r.pick(['まぐろ', 'プレイヤー2', 'Bob', 'P_2']);
				const v1 = r.int(1, 100);
				const v2 = r.int(1, 100);
				const singleEntry = r.bool(0.4);
				return { name1, name2, v1, v2, singleEntry, chosen: r.pick(['p1', 'p2']) };
			},
			({ name1, name2, v1, v2, singleEntry, chosen }) => {
				const st = createDefaultState();
				st.p1.name = name1;
				st.p2.name = name2;
				const e1 = { messageId: 'msg-1', userId: 'u1', username: name1, displayName: name1, value: v1, timestampMs: 1000 };
				const e2 = { messageId: 'msg-2', userId: 'u2', username: name2, displayName: name2, value: v2, timestampMs: 1001 };
				const rolls = {
					enabled: true,
					configured: true,
					status: 'listening',
					error: null,
					channelId: '123',
					p1Roll: e1,
					p2Roll: singleEntry ? null : e2,
					unmatched: [],
					missingContentIntent: false,
					updatedAtMs: 1001
				};
				const res = resolveSideSelectRolls(st.p1, st.p2, chosen, rolls);
				if (singleEntry) {
					assert.ok(res.p1Roll === null || res.p2Roll === null, 'single entry must not be claimed by both slots');
				}
			}
		);
	});

	it('applyBeatKhanaOverlayToState() preserves Technical Break immunity, auto-clears expired BK timeouts, and keeps latest map action & idempotent ReplayCallEvent', () => {
		const st = createDefaultState();
		st.breakTimeout = {
			active: true,
			guid: 'local-tech-1',
			kind: 'technical',
			callerSlot: null,
			callerName: 'Technical Break',
			callerAvatar: '/saba-mark-white.png',
			durationSeconds: 0,
			startedAtMs: Date.now() - 5000,
			endsAtMs: null,
			source: 'manual',
			calledByName: 'Operator'
		};

		st.draftFlow.bkMatchGuid = 'match-1';
		const baseOverlay = {
			notice: { kind: 'replay', teamGuid: 't1', mapGuid: 'map-1' },
			match: {
				guid: 'match-1',
				maxScore: 3,
				side1TeamGuid: 't1',
				teams: [
					{ teamGuid: 't1', teamIndex: 0, points: 0, replaysRemaining: 0, replaysUsed: 1, team: { guid: 't1', name: 'P1', isSolo: true, captain: { guid: 'u1', username: 'P1' } } },
					{ teamGuid: 't2', teamIndex: 1, points: 0, replaysRemaining: 1, replaysUsed: 0, team: { guid: 't2', name: 'P2', isSolo: true, captain: { guid: 'u2', username: 'P2' } } }
				],
				mapPool: {
					name: 'Pool',
					maps: [{ guid: 'map-1', map: { guid: 'map-1', hash: 'A'.repeat(40), name: 'Map One', difficulty: 'ExpertPlus' } }]
				},
				picksBans: [
					{ mapGuid: 'map-1', actionType: 'mapBan', actionerGuid: 't1', flowOrder: 1 },
					{ mapGuid: 'map-1', actionType: 'mapPick', actionerGuid: 't2', flowOrder: 2 }
				],
				timeout: { guid: 'bk-to-1', kind: 'Technical', teamGuid: 't1', duration: 300, endsAt: new Date(Date.now() + 200_000).toISOString() },
				scores: []
			}
		};

		applyBeatKhanaOverlayToState(st, baseOverlay);
		// Technical break immunity
		assert.equal(st.breakTimeout.kind, 'technical');
		assert.equal(st.breakTimeout.source, 'manual');
		// Latest map action wins (pick overrides earlier ban)
		assert.equal(st.maps[0].status, 'picked');
		assert.equal(st.maps[0].actionedBy, 'p2');
		assert.equal(st.draftFlow.bkMapActionCount, 1);
		// ReplayCallEvent fired once
		const firstSeq = st.lastReplayCallEvent?.seq ?? 0;
		assert.equal(firstSeq, 1);

		// Now scores arrive for the same replay call -> enriches toBeatScore WITHOUT bumping seq!
		baseOverlay.match.scores = [
			{ mapGuid: 'map-1', teamGuid: 't1', userGuid: 'u1', score: 450_000, accuracy: 93.2, isCallingReplay: true, createdAt: 1000 },
			{ mapGuid: 'map-1', teamGuid: 't2', userGuid: 'u2', score: 520_000, accuracy: 96.4, isCallingReplay: false, createdAt: 1100 }
		];
		applyBeatKhanaOverlayToState(st, baseOverlay);
		assert.equal(st.lastReplayCallEvent?.seq, firstSeq);
		assert.equal(st.lastReplayCallEvent?.toBeatScore, 520_000);

		// End technical break, then feed an ALREADY-EXPIRED BeatKhana timeout -> must stay inactive
		st.breakTimeout.active = false;
		st.breakTimeout.kind = 'team';
		st.breakTimeout.source = 'beatkhana';
		baseOverlay.match.timeout = { guid: 'bk-expired', kind: 'team', teamGuid: 't1', duration: 300, endsAt: new Date(Date.now() - 10_000).toISOString() };
		applyBeatKhanaOverlayToState(st, baseOverlay);
		assert.equal(st.breakTimeout.active, false);
	});

	it('parseRealtimeScore() always emits finite non-negative integers and valid accuracy/health bounds', () => {
		forAll(
			300,
			0x5007,
			(r) => ({
				score: r.weirdNumber(),
				scoreWithModifiers: r.bool() ? r.weirdNumber() : undefined,
				maxScore: r.weirdNumber(),
				accuracy: r.bool(0.7) ? r.weirdNumber() : undefined,
				combo: r.weirdNumber(),
				notesMissed: r.weirdNumber(),
				badCuts: r.weirdNumber(),
				wallHits: r.weirdNumber(),
				bombHits: r.weirdNumber(),
				playerHealth: r.bool() ? r.weirdNumber() : undefined
			}),
			(raw) => {
				const t = parseRealtimeScore(raw);
				for (const k of ['score', 'combo', 'notesMissed', 'badCuts', 'wallHits', 'bombHits']) {
					assert.ok(Number.isInteger(t[k]) && t[k] >= 0, `${k} invalid: ${t[k]}`);
				}
				assert.ok(Number.isFinite(t.accuracy) && t.accuracy >= 0 && t.accuracy <= 100);
				if (t.playerHealth !== undefined) {
					assert.ok(Number.isFinite(t.playerHealth) && t.playerHealth >= 0 && t.playerHealth <= 1);
				}
			}
		);
	});
});

describe('Property tests: Security, SSRF, Same-Origin, Retry-After & Spotify URI (a06b994)', () => {
	it('isDisallowedHost() & validateBeatKhanaApiUrl() block all private/loopback/IPv4-mapped/query URLs and allow fc/fd public domains', () => {
		forAll(
			200,
			0x6001,
			(r) => ({
				a: r.int(0, 255),
				b: r.int(0, 255),
				c: r.int(0, 255),
				priv172: r.int(16, 31),
				cgnat: r.int(64, 127),
				fe80Hex: r.pick(['fe80', 'fe90', 'fea0', 'febf'])
			}),
			({ a, b, c, priv172, cgnat, fe80Hex }) => {
				const mustBlock = [
					`127.${a}.${b}.${c}`,
					`10.${a}.${b}.${c}`,
					`172.${priv172}.${b}.${c}`,
					`192.168.${b}.${c}`,
					`169.254.${b}.${c}`,
					`0.${a}.${b}.${c}`,
					`100.${cgnat}.${b}.${c}`,
					`::ffff:127.0.0.1`,
					`::ffff:10.${a}.${b}.${c}`,
					`::ffff:7f00:1`,
					`${fe80Hex}::1`,
					'fc00::1',
					'fd12::1',
					'localhost',
					'foo.localhost',
					'printer.local',
					'svc.internal'
				];
				for (const h of mustBlock) {
					assert.equal(isDisallowedHost(h), true, `expected blocked host: ${h}`);
				}
				const mustAllow = ['api.beatkhana.com', 'fc.beatkhana.com', 'fd00.example.com', '8.8.8.8'];
				for (const h of mustAllow) {
					assert.equal(isDisallowedHost(h), false, `false positive block on: ${h}`);
				}
			}
		);

		assert.equal(validateBeatKhanaApiUrl('http://api.beatkhana.com/api').ok, false);
		assert.equal(validateBeatKhanaApiUrl('https://api.beatkhana.com/api?foo=bar').ok, false);
		assert.equal(validateBeatKhanaApiUrl('https://api.beatkhana.com/api#frag').ok, false);
		assert.equal(validateBeatKhanaApiUrl('https://[::ffff:127.0.0.1]/api').ok, false);
		assert.deepEqual(validateBeatKhanaApiUrl('https://fc.beatkhana.com/api/'), {
			ok: true,
			apiUrl: 'https://fc.beatkhana.com/api'
		});
	});

	it('isAllowedSameOriginHeaders() blocks cross-site, wrong origin, and HTTPS->HTTP downgrade', () => {
		forAll(
			150,
			0x6002,
			(r) => ({ host: `${r.str(5)}.example.com`, evil: `${r.str(5)}.evil.test` }),
			({ host, evil }) => {
				assert.equal(
					isAllowedSameOriginHeaders({ origin: `https://${host}`, secFetchSite: 'same-origin', host, forwardedHost: undefined, forwardedProto: 'https', urlHost: host, urlProtocol: 'https:' }),
					true
				);
				assert.equal(
					isAllowedSameOriginHeaders({ origin: `http://${host}`, secFetchSite: 'same-origin', host, forwardedHost: undefined, forwardedProto: 'https', urlHost: host, urlProtocol: 'https:' }),
					false,
					'HTTPS->HTTP origin downgrade must be rejected'
				);
				assert.equal(
					isAllowedSameOriginHeaders({ origin: `https://${evil}`, secFetchSite: 'cross-site', host, forwardedHost: undefined, forwardedProto: 'https', urlHost: host, urlProtocol: 'https:' }),
					false
				);
				// Rightmost x-forwarded-host wins against spoofing
				assert.equal(
					isAllowedSameOriginHeaders({ origin: `https://${evil}`, secFetchSite: 'same-site', host, forwardedHost: `${evil}, ${host}`, forwardedProto: 'https', urlHost: host, urlProtocol: 'https:' }),
					false
				);
			}
		);
	});

	it('parseRetryAfterSec() never produces NaN across numeric, HTTP-date, and garbage inputs', () => {
		forAll(
			200,
			0x6003,
			(r) => ({
				sec: r.int(-50, 500),
				deltaMs: r.int(-30_000, 120_000),
				garbage: r.pick(['', 'abc', null, undefined, 'NaN', 'Infinity'])
			}),
			({ sec, deltaMs, garbage }) => {
				for (const raw of [String(sec), new Date(Date.now() + deltaMs).toUTCString(), garbage]) {
					const out = parseRetryAfterSec(raw, 5, 60);
					assert.ok(Number.isFinite(out) && out >= 1 && out <= 60, `bad retry-after: ${out} for ${raw}`);
				}
			}
		);
	});

	it('validateSpotifyRedirectUri() rejects localhost, fragments, credentials, and non-loopback http', () => {
		assert.equal(validateSpotifyRedirectUri('http://localhost:3000/api/spotify/callback').ok, false);
		assert.equal(validateSpotifyRedirectUri('http://127.0.0.1:3000/api/spotify/callback#frag').ok, false);
		assert.equal(validateSpotifyRedirectUri('https://user:pass@example.com/callback').ok, false);
		assert.equal(validateSpotifyRedirectUri('http://example.com/callback').ok, false);
		assert.equal(validateSpotifyRedirectUri('http://127.0.0.1:3000/api/spotify/callback').ok, true);
		assert.equal(validateSpotifyRedirectUri('https://overlay.example.com/api/spotify/callback').ok, true);
	});
});

describe('Property tests: Discord Roll Watcher regex invariants (c5178e7, aa5c409)', () => {
	it('extractRollValue() extracts exact 1..100 values across templates and rejects prose, decimals, negatives, and out-of-range values', () => {
		forAll(
			300,
			0x7001,
			(r) => ({ n: r.int(1, 100), bad: r.pick([0, 101, 1000, 9999]), tpl: r.int(0, 5) }),
			({ n, bad, tpl }) => {
				const templates = [
					`<@123456789012345678> You rolled **${n}**`,
					`You rolled a 100-sided die and got **${n}**`,
					`You rolled 1 to 100: **${n}**`,
					`You rolled **1** die (1-100) and got **${n}**`,
					`🎲 **Player** rolled **${n}**`,
					`<@999> rolled 100 sided die: ${n}`
				];
				assert.equal(extractRollValue({ content: templates[tpl] }), n, `failed template: ${templates[tpl]}`);
				assert.equal(extractRollValue({ content: `You rolled ${bad}` }), null);
				assert.equal(extractRollValue({ content: `You rolled -${n}` }), null);
				assert.equal(extractRollValue({ content: `You rolled ${n}.5` }), null);
				assert.equal(extractRollValue({ content: `We rolled out ${n} new maps today` }), null);
			}
		);
	});

	it('isRollBotMessage() ignores non-bot users and moderation messages', () => {
		assert.equal(isRollBotMessage({ author: { bot: false, username: 'Dyno' }, content: 'You rolled 50' }), false);
		assert.equal(isRollBotMessage({ author: { bot: true, id: '155149108183695360', username: 'Dyno' }, content: 'Case #42: Muted user' }), false);
		assert.equal(isRollBotMessage({ author: { bot: true, id: '155149108183695360', username: 'Dyno' }, content: 'You rolled **50**' }), true);
	});
});

describe('Integration invariants: WebSocket bridge (/ws vs /control/ws)', () => {
	function connectWs(url, headers = {}) {
		return new Promise((resolve, reject) => {
			const ws = new WebSocket(url, { headers });
			ws.once('open', () => resolve(ws));
			ws.once('error', reject);
		});
	}

	function nextMsg(ws, predicate = () => true, timeoutMs = 1500) {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				ws.off('message', onMsg);
				reject(new Error('Timed out waiting for WS message'));
			}, timeoutMs);
			const onMsg = (buf) => {
				const msg = JSON.parse(String(buf));
				if (predicate(msg)) {
					clearTimeout(timer);
					ws.off('message', onMsg);
					resolve(msg);
				}
			};
			ws.on('message', onMsg);
		});
	}

	it('enforces read-only /ws, strips secrets, validates telemetry seq/mapId, and syncs racing init_state', async () => {
		const server = http.createServer((_req, res) => res.end('ok'));
		const wss = attachOverlayWebSocket(server);
		await new Promise((r) => server.listen(0, '127.0.0.1', r));
		const { port } = server.address();
		const origin = `http://127.0.0.1:${port}`;

		try {
			const overlayWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
			const control1 = await connectWs(`ws://127.0.0.1:${port}/control/ws`, { Origin: origin });

			// Control 1 sends initial state containing raw BeatKhana secrets
			const st = createDefaultState();
			st.sceneSeq = 5;
			st.activeMapId = 'map-alpha';
			st.beatkhana.authToken = 'bk_super_secret';
			st.beatkhana.refreshToken = 'rt_secret';
			st.beatkhana.oauthClientSecret = 'cs_secret';

			const statePromise = nextMsg(overlayWs, (m) => m.type === 'state');
			control1.send(JSON.stringify({ type: 'set_state', state: st }));
			const received = await statePromise;

			// Secrets must be stripped server-side before reaching /ws
			assert.equal(received.state.beatkhana.authToken, '');
			assert.equal(received.state.beatkhana.refreshToken, '');
			assert.equal(received.state.beatkhana.oauthClientSecret, '');
			assert.equal(received.state.beatkhana.hasAuthToken, true);

			// Read-only /ws cannot overwrite state
			overlayWs.send(JSON.stringify({ type: 'set_state', state: { ...st, roundName: 'HACKED' } }));

			// Telemetry seq & mapId gating: wrong mapId ignored, stale seq ignored, valid seq forwarded
			const telPromise = nextMsg(overlayWs, (m) => m.type === 'telemetry');
			control1.send(JSON.stringify({ type: 'set_telemetry', seq: 5, mapId: 'wrong-map', p1: { score: 111 } }));
			control1.send(JSON.stringify({ type: 'set_telemetry', seq: 3, mapId: 'map-alpha', p1: { score: 333 } }));
			control1.send(JSON.stringify({ type: 'set_telemetry', seq: 5, mapId: 'map-alpha', p1: { score: 222 } }));
			const telMsg = await telPromise;
			assert.equal(telMsg.seq, 5);
			assert.equal(telMsg.p1.score, 222);

			// Racing second control client sending init_state gets authoritative state back
			const control2 = await connectWs(`ws://127.0.0.1:${port}/control/ws`, { Origin: origin });
			const authStatePromise = nextMsg(control2, (m) => m.type === 'state');
			control2.send(JSON.stringify({ type: 'init_state', state: { ...st, roundName: 'STALE_TAB' } }));
			const authState = await authStatePromise;
			assert.notEqual(authState.state.roundName, 'HACKED');
			assert.notEqual(authState.state.roundName, 'STALE_TAB');

			overlayWs.terminate();
			control1.terminate();
			control2.terminate();
		} finally {
			for (const c of wss.clients) c.terminate();
			wss.close();
			await new Promise((r) => server.close(r));
		}
	});
});
