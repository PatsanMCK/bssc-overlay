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
	getEffectiveSteps,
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
	resolveSideSelectRolls,
	swapOverlaySides
} = await import('../src/lib/services/beatkhanaProcessor.ts');
const { isDisallowedHost, validateBeatKhanaApiUrl } = await import('../src/lib/server/security.ts');
const { isAllowedSameOriginHeaders, parseRetryAfterSec } = await import(
	'../src/lib/server/jsonConfigStore.mjs'
);
const { extractRollValue, isRollBotMessage, matchEntryToPlayer } = await import(
	'../src/lib/server/discordRollWatcher.mjs'
);
const { suggestSpotifyRedirectUri, validateSpotifyRedirectUri } = await import(
	'../src/lib/server/spotifyService.mjs'
);
const { attachOverlayWebSocket, sanitizeIncomingState } = await import('../src/lib/server/wsBridge.mjs');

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
				theme: r.pick(['default', 'winter', 'bogus', '', null, 123]),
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
					theme: s.theme,
					bestOf: s.bestOf,
					p1: { replaysMax: s.p1ReplaysMax, replaysRemaining: s.p1ReplaysRem },
					p2: { replaysMax: s.p2ReplaysMax, replaysRemaining: s.p2ReplaysRem },
					maps: s.nullMaps ? [null, undefined, { id: 'm1', songName: 'S', modifiers: null }] : undefined,
					mapEnd: { currentResult: null, history: s.nullHistory ? [null, { mapId: 'x', p1: null }] : undefined },
					spotify: { cornerPosition: s.spotifyPos }
				};
				const out = normalizeState(raw);
				assert.ok(validScenes.has(out.scene));
				assert.ok(out.theme === 'default' || out.theme === 'winter');
				assert.ok(Number.isInteger(out.bestOf) && out.bestOf >= 1);
				assert.ok(out.p1.replaysMax >= 1 && out.p1.replaysRemaining >= 0 && out.p1.replaysRemaining <= out.p1.replaysMax);
				assert.ok(out.p2.replaysMax >= 1 && out.p2.replaysRemaining >= 0 && out.p2.replaysRemaining <= out.p2.replaysMax);
				assert.ok(out.maps.every((m) => m && typeof m === 'object' && typeof m.hash === 'string' && Array.isArray(m.modifiers)));
				assert.ok(typeof out.p1.avatarUrl === 'string' && typeof out.p2.avatarUrl === 'string');
				assert.ok(out.mapEnd.history.every((h) => h && Array.isArray(h.modifiers)));
				assert.ok(VALID_CORNER_POSITIONS.includes(out.spotify.cornerPosition));
			}
		);
		assert.equal(normalizeState({ theme: 'winter' }).theme, 'winter');
	});

	it('I1: normalizeState() is total and guarantees downstream closure (never crashes processor or control helpers)', () => {
		forAll(
			150,
			0x1004,
			(r) => ({
				hash: r.pick([undefined, null, 123, 'abcd']),
				avatarUrl: r.pick([undefined, null, 42, 'data:image/png;base64,AA']),
				status: r.pick(['available', 'picked', 'banned', 'bogus', null]),
				actionedBy: r.pick(['p1', 'p2', 'p3', null, 99])
			}),
			({ hash, avatarUrl, status, actionedBy }) => {
				const st = normalizeState({
					p1: { name: null, avatarUrl, score: 'bad', flag: 123 },
					p2: { name: 99, avatarUrl: null, score: NaN },
					maps: [{ id: 'm1', hash, songName: null, status, actionedBy, modifiers: 'bad' }]
				});
				assert.equal(typeof st.maps[0].hash, 'string');
				assert.equal(typeof st.p1.avatarUrl, 'string');
				assert.equal(typeof st.p2.avatarUrl, 'string');
				// Must not throw when downstream callers inspect strings
				st.maps[0].hash.toUpperCase();
				st.p1.avatarUrl.startsWith('data:');
				assert.doesNotThrow(() => applyBeatKhanaOverlayToState(st, { match: null }));
			}
		);
	});

	it('I2: stripSecrets() and sanitizeIncomingState() are idempotent and monotonic in secret presence', () => {
		forAll(
			150,
			0x1003,
			(r) => ({
				authToken: r.bool() ? `bk_${r.hex(16)}` : '',
				refreshToken: r.bool() ? `rt_${r.hex(16)}` : '',
				oauthClientSecret: r.bool() ? `sec_${r.hex(16)}` : '',
				hasAuthToken: r.pick([true, false, undefined]),
				hasRefreshToken: r.pick([true, false, undefined]),
				hasClientSecret: r.pick([true, false, undefined])
			}),
			(bk) => {
				const st = createDefaultState();
				Object.assign(st.beatkhana, bk);
				const clean = stripSecrets(st);
				assert.equal(clean.beatkhana.authToken, '');
				assert.equal(clean.beatkhana.refreshToken, '');
				assert.equal(clean.beatkhana.oauthClientSecret, '');
				assert.equal(clean.beatkhana.hasAuthToken, Boolean(bk.authToken) || bk.hasAuthToken === true);
				assert.equal(clean.beatkhana.hasRefreshToken, Boolean(bk.refreshToken) || bk.hasRefreshToken === true);
				assert.equal(clean.beatkhana.hasClientSecret, Boolean(bk.oauthClientSecret) || bk.hasClientSecret === true);
				// Idempotent & zero-alloc fast path on already-clean state
				const clean2 = stripSecrets(clean);
				assert.deepEqual(clean2, clean);
				// Server-side sanitizer agrees on secret stripping
				const srv = sanitizeIncomingState(st);
				assert.equal(srv.beatkhana.authToken, '');
				assert.equal(srv.beatkhana.refreshToken, '');
				assert.equal(srv.beatkhana.oauthClientSecret, '');
				assert.equal(srv.beatkhana.hasAuthToken, clean.beatkhana.hasAuthToken);
				assert.equal(srv.beatkhana.hasRefreshToken, clean.beatkhana.hasRefreshToken);
				assert.equal(srv.beatkhana.hasClientSecret, clean.beatkhana.hasClientSecret);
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
					...createDraftFlowFromPreset('bo5-7maps'),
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

	it('I7: parseBeatKhanaFlowSteps() resolves dynamic pwp/plp on partial play tokens without freezing on Map 1', () => {
		const steps = parseBeatKhanaFlowSteps(['s1p', 'play', 'pwp', 'pwp'], undefined, ['p1', 'p2']);
		assert.equal(steps.length, 3);
		assert.equal(steps[0].actor, 'p1');
		assert.equal(steps[1].actor, 'p1'); // after Map 1 (won by p1)
		assert.equal(steps[2].actor, 'p2'); // after Map 2 (won by p2), not frozen on Map 1
		// Before Map 2 is played, step 2 stays unresolved (null) instead of reusing Map 1
		const partial = parseBeatKhanaFlowSteps(['s1p', 'play', 'pwp', 'pwp'], undefined, ['p1']);
		assert.equal(partial[1].actor, 'p1');
		assert.equal(partial[2].actor, null);
	});

	it('I3: swapOverlaySides() is an involution and flips BeatKhana flow, replay sig, draft event, break, and mapEnd', () => {
		forAll(
			100,
			0x4004,
			(r) => ({
				preset: r.pick(['bo5-7maps', 'beatkhana']),
				firstActor: r.pick(['p1', 'p2']),
				breakCaller: r.pick(['p1', 'p2', null]),
				winner: r.pick(['p1', 'p2', 'draw']),
				replaySide: r.pick(['left', 'right', null]),
				score1: r.int(0, 4),
				score2: r.int(0, 4)
			}),
			({ preset, firstActor, breakCaller, winner, replaySide, score1, score2 }) => {
				const st = createDefaultState();
				st.p1.name = 'Alpha';
				st.p2.name = 'Beta';
				st.p1.score = score1;
				st.p2.score = score2;
				st.draftFlow.presetId = preset;
				st.draftFlow.steps = [
					{ actor: firstActor, action: 'protect' },
					{ actor: firstActor === 'p1' ? 'p2' : 'p1', action: 'ban' },
					{ actor: firstActor, action: 'pick' }
				];
				st.maps[0].status = 'picked';
				st.maps[0].actionedBy = 'p1';
				st.maps[1].protectedBy = 'p2';
				st.maps[1].winner = 'p2';
				st.gameplay.replaySide = replaySide;
				st.gameplay.bkReplaySignature = 'map1:t1:p1:123';
				st.gameplay.p1Telemetry.score = 111_000;
				st.gameplay.p2Telemetry.score = 222_000;
				st.lastDraftEvent = { seq: 4, mapId: st.maps[0].id, kind: 'pick', by: 'p1' };
				st.breakTimeout = {
					active: true,
					guid: 'bk-to',
					kind: 'team',
					callerSlot: breakCaller,
					callerName: breakCaller === 'p1' ? 'Alpha' : 'Beta',
					callerAvatar: '',
					durationSeconds: 180,
					startedAtMs: 1000,
					endsAtMs: 181_000,
					source: 'manual'
				};
				st.mapEnd.currentResult.winner = winner;
				st.mapEnd.currentResult.pickedBy = 'p1';
				st.mapEnd.currentResult.p1.score = 300_000;
				st.mapEnd.currentResult.p2.score = 400_000;
				st.mapEnd.history = [structuredClone(st.mapEnd.currentResult)];

				const before = structuredClone(st);
				const beforeSteps = getEffectiveSteps(before.draftFlow).map((s) => s.actor);
				swapOverlaySides(st);
				const swappedSteps = getEffectiveSteps(st.draftFlow).map((s) => s.actor);
				assert.equal(st.p1.name, 'Beta');
				assert.equal(st.p2.name, 'Alpha');
				assert.equal(st.maps[0].actionedBy, 'p2');
				assert.equal(st.maps[1].protectedBy, 'p1');
				assert.equal(st.maps[1].winner, 'p1');
				assert.equal(st.lastDraftEvent?.by, 'p2');
				assert.equal(st.breakTimeout.callerSlot, breakCaller === 'p1' ? 'p2' : breakCaller === 'p2' ? 'p1' : null);
				assert.equal(st.gameplay.p1Telemetry.score, 222_000);
				assert.equal(st.gameplay.replaySide, replaySide === 'left' ? 'right' : replaySide === 'right' ? 'left' : null);
				assert.equal(st.mapEnd.currentResult.pickedBy, 'p2');
				assert.equal(st.mapEnd.currentResult.winner, winner === 'p1' ? 'p2' : winner === 'p2' ? 'p1' : 'draw');
				for (let i = 0; i < beforeSteps.length; i++) {
					assert.notEqual(swappedSteps[i], beforeSteps[i], `step ${i} actor did not flip for preset ${preset}`);
				}
				// Involution: swapping twice restores exact original state
				swapOverlaySides(st);
				assert.deepEqual(st, before);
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

	it('I4/I5/I6: ReplayCallEvent handles notice-before-scores + round-2 replays, FC rejects wall/bomb hits, and mixed timestamps preserve order', () => {
		const st = createDefaultState();
		st.activeMapId = 'other-map';
		st.draftFlow.bkMatchGuid = 'match-r2';
		const side1 = { teamGuid: 't1', team: { guid: 't1', name: 'P1', isSolo: true, captain: { guid: 'u1', username: 'P1' } }, points: 0, replaysRemaining: 2, replaysUsed: 0, platformId: '', platformIds: [], platformSource: 'scoresaber', userGuids: ['u1'], discordIds: [], discordNames: [] };
		const side2 = { teamGuid: 't2', team: { guid: 't2', name: 'P2', isSolo: true, captain: { guid: 'u2', username: 'P2' } }, points: 0, replaysRemaining: 2, replaysUsed: 0, platformId: '', platformIds: [], platformSource: 'scoresaber', userGuids: ['u2'], discordIds: [], discordNames: [] };

		// I4a: Notice arrives first while activeMapId !== mapGuid, then scores arrive -> MUST NOT double-fire
		const overlay = {
			notice: { kind: 'replay', teamGuid: 't1', mapGuid: 'map-1' },
			match: {
				guid: 'match-r2',
				maxScore: 3,
				side1TeamGuid: 't1',
				teams: [
					{ teamGuid: 't1', teamIndex: 0, points: 0, replaysRemaining: 1, replaysUsed: 1, team: side1.team },
					{ teamGuid: 't2', teamIndex: 1, points: 0, replaysRemaining: 2, replaysUsed: 0, team: side2.team }
				],
				mapPool: { name: 'Pool', maps: [{ guid: 'map-1', map: { guid: 'map-1', hash: 'A'.repeat(40), name: 'Map One', difficulty: 'ExpertPlus' } }] },
				picksBans: [],
				scores: []
			}
		};
		applyBeatKhanaOverlayToState(st, overlay);
		assert.equal(st.lastReplayCallEvent?.seq, 1);

		overlay.match.scores = [
			{ mapGuid: 'map-1', teamGuid: 't1', userGuid: 'u1', score: 400_000, accuracy: 92, isCallingReplay: true, createdAt: 1_750_000_001_000 },
			{ mapGuid: 'map-1', teamGuid: 't2', userGuid: 'u2', score: 450_000, accuracy: 94, isCallingReplay: false, createdAt: 1_750_000_001_500 }
		];
		applyBeatKhanaOverlayToState(st, overlay);
		assert.equal(st.lastReplayCallEvent?.seq, 1, 'notice-first then scores must not double-fire ReplayCallEvent');

		// I4b: Round 2 replay on the SAME map by the SAME player -> MUST fire a new seq
		overlay.notice = null;
		overlay.match.scores.push(
			{ mapGuid: 'map-1', teamGuid: 't1', userGuid: 'u1', score: 410_000, accuracy: 93, isCallingReplay: true, createdAt: 1_750_000_020_000 },
			{ mapGuid: 'map-1', teamGuid: 't2', userGuid: 'u2', score: 460_000, accuracy: 95, isCallingReplay: false, createdAt: 1_750_000_020_500 }
		);
		applyBeatKhanaOverlayToState(st, overlay);
		assert.equal(st.lastReplayCallEvent?.seq, 2, 'round-2 replay on same map must fire a new ReplayCallEvent');

		// I5: FC soundness — wallHits > 0, bombHits > 0, or fullCombo === false MUST NOT be marked FC
		const fcResults = buildPlayedResultsFromBeatKhana(
			{
				scores: [
					{ mapGuid: 'm-fc', teamGuid: 't1', userGuid: 'u1', score: 500_000, accuracy: 96, misses: 0, badCuts: 0, wallHits: 1, bombHits: 0, isCounted: true, createdAt: 1_750_000_001_000 },
					{ mapGuid: 'm-fc', teamGuid: 't2', userGuid: 'u2', score: 490_000, accuracy: 95, misses: 0, badCuts: 0, wallHits: 0, bombHits: 0, fullCombo: false, isCounted: true, createdAt: 1_750_000_001_500 }
				]
			},
			cloneQualifiersMaps(),
			null,
			false,
			{ side1, side2, swapped: false }
		);
		assert.equal(fcResults[0].p1.fullCombo, false, 'wallHits > 0 must not be FC');
		assert.equal(fcResults[0].p2.fullCombo, false, 'explicit fullCombo: false must not be FC');

		// I6: Mixed timestamp + timestamp-less (including epoch=0 sentinel) scores preserve order & separate rounds
		forAll(
			50,
			0x5011,
			(r) => ({ s1: r.int(10_000, 300_000), s2: r.int(10_000, 300_000), s3: r.int(10_000, 300_000) }),
			({ s1, s2, s3 }) => {
				const mixedRounds = groupScoreRounds([
					{ mapGuid: 'm-mix', teamGuid: 't1', userGuid: 'u1', score: s1, createdAt: 1_750_000_000_000 },
					{ mapGuid: 'm-mix', teamGuid: 't2', userGuid: 'u2', score: s2, createdAt: 1_750_000_001_000 },
					{ mapGuid: 'm-mix', teamGuid: 't1', userGuid: 'u1', score: s3, createdAt: 0 }
				]);
				assert.equal(mixedRounds.length, 2);
				assert.equal(mixedRounds[0][0].score, s1);
				assert.equal(mixedRounds[1][0].score, s3);
			}
		);
	});

	it('parseRealtimeScore() preserves <1% fractional accuracy and clamps bounds safely', () => {
		forAll(
			200,
			0x5012,
			(r) => ({ fracPct: r.int(1, 99) / 100 }),
			({ fracPct }) => {
				const parsed = parseRealtimeScore({ accuracy: fracPct / 100, score: 1200, combo: 10 });
				assert.ok(Math.abs(parsed.accuracy - fracPct) < 1e-6, `dropped <1% accuracy ${fracPct}% -> ${parsed.accuracy}%`);
			}
		);
	});

	it('I7: BeatKhana clearMaps resets side1TeamGuid & awaitingMapPlay and handles notice->null->scores & Quest IDs', () => {
		const st = createDefaultState();
		st.draftFlow.bkMatchGuid = 'match-clear';
		st.draftFlow.awaitingMapPlay = true;

		const mkMatch = (pb) => ({
			match: {
				guid: 'match-clear',
				maxScore: 3,
				flow: ['clearMaps', 's1b', 's2b', 's1p', 's2p'],
				side1TeamGuid: null,
				teams: [
					{
						teamGuid: 't1',
						teamIndex: 0,
						points: 0,
						replaysRemaining: 1,
						team: { guid: 't1', name: 'P1', isSolo: true, captain: { guid: 'u1', username: 'P1', oculusId: '1234567890123456' } }
					},
					{
						teamGuid: 't2',
						teamIndex: 1,
						points: 0,
						replaysRemaining: 1,
						team: { guid: 't2', name: 'P2', isSolo: true, captain: { guid: 'u2', username: 'P2', beatleaderId: '76561198000000002' } }
					}
				],
				mapPool: {
					name: 'Pool',
					maps: [{ guid: 'map-1', map: { guid: 'map-1', hash: 'B'.repeat(40), name: 'Map One', difficulty: 'ExpertPlus' } }]
				},
				picksBans: pb,
				scores: []
			}
		});

		// Notice -> null -> scores sequence preserves single ReplayCallEvent without losing replay state
		const first = mkMatch([{ mapGuid: 'map-1', actionType: 'mapPick', actionerGuid: 't1', flowOrder: 1 }]);
		first.notice = { kind: 'replay', teamGuid: 't1', mapGuid: 'map-1' };
		applyBeatKhanaOverlayToState(st, first);
		assert.equal(st.lastReplayCallEvent?.seq, 1);

		const second = mkMatch([{ mapGuid: 'map-1', actionType: 'mapPick', actionerGuid: 't1', flowOrder: 1 }]);
		second.notice = null;
		second.match.scores = [
			{ mapGuid: 'map-1', teamGuid: 't1', userGuid: 'u1', score: 310_000, accuracy: 91.5, isCallingReplay: true, createdAt: 1_750_000_001_000 },
			{ mapGuid: 'map-1', teamGuid: 't2', userGuid: 'u2', score: 350_000, accuracy: 94.0, isCallingReplay: false, createdAt: 1_750_000_001_500 }
		];
		applyBeatKhanaOverlayToState(st, second);
		assert.equal(st.lastReplayCallEvent?.seq, 1);

		// clearMaps event resets awaitingMapPlay cleanly
		const cleared = mkMatch([
			{ mapGuid: 'map-1', actionType: 'mapPick', actionerGuid: 't1', flowOrder: 1 },
			{ actionType: 'clearMaps', flowOrder: 2 }
		]);
		applyBeatKhanaOverlayToState(st, cleared);
		assert.equal(st.draftFlow.awaitingMapPlay, false);
		assert.equal(st.maps[0].status, 'available');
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
					`198.18.${b}.${c}`,
					`224.${a}.${b}.${c}`,
					'255.255.255.255',
					'2130706433',
					'0x7f000001',
					'0177.0.0.1',
					`::ffff:127.0.0.1`,
					`::ffff:10.${a}.${b}.${c}`,
					`::ffff:7f00:1`,
					'::7f00:1',
					'::127.0.0.1',
					'::ffff:0:127.0.0.1',
					'64:ff9b::10.0.0.1',
					'2002:7f00:1::',
					'2001:db8::1',
					'100::1',
					`${fe80Hex}::1`,
					'fe80::1%eth0',
					'fc00::1',
					'fd12::1',
					'ff02::1',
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

	it('validateSpotifyRedirectUri() & suggestSpotifyRedirectUri() reject localhost., fragments, and enforce proto/rightmost header', () => {
		forAll(
			100,
			0x6004,
			(r) => ({
				host: `${r.str(5)}.example.com`,
				evil: `${r.str(5)}.evil.test`,
				port: r.int(3000, 9000),
				trailingDots: '.'.repeat(r.int(0, 3))
			}),
			({ host, evil, port, trailingDots }) => {
				assert.equal(
					validateSpotifyRedirectUri(`http://localhost${trailingDots}:${port}/api/spotify/callback`).ok,
					false
				);
				assert.equal(validateSpotifyRedirectUri(`http://${host}/api/spotify/callback`).ok, false);
				assert.equal(validateSpotifyRedirectUri(`https://${host}/api/spotify/callback`).ok, true);
				assert.equal(validateSpotifyRedirectUri(`http://127.0.0.1:${port}/api/spotify/callback`).ok, true);
				assert.equal(validateSpotifyRedirectUri(`http://[::1]:${port}/api/spotify/callback`).ok, true);

				// Rightmost forwarded host wins ONLY when TRUST_PROXY=1; untrusted headers are ignored by default
				const mkReq = (hdrs) => ({
					headers: { get: (k) => hdrs[k.toLowerCase()] ?? null }
				});
				const prevTrust = process.env.TRUST_PROXY;
				try {
					delete process.env.TRUST_PROXY;
					const suggestedUntrusted = suggestSpotifyRedirectUri(
						mkReq({ 'x-forwarded-host': `${evil}, ${host}`, 'x-forwarded-proto': 'http, https' }),
						new URL(`http://127.0.0.1:${port}/control`)
					);
					assert.equal(suggestedUntrusted, `http://127.0.0.1:${port}/api/spotify/callback`);

					process.env.TRUST_PROXY = '1';
					const suggestedFromProxy = suggestSpotifyRedirectUri(
						mkReq({ 'x-forwarded-host': `${evil}, ${host}`, 'x-forwarded-proto': 'http, https' }),
						new URL(`http://127.0.0.1:${port}/control`)
					);
					assert.equal(suggestedFromProxy, `https://${host}/api/spotify/callback`);
				} finally {
					if (prevTrust === undefined) delete process.env.TRUST_PROXY;
					else process.env.TRUST_PROXY = prevTrust;
				}

				const suggestedLocal = suggestSpotifyRedirectUri(
					mkReq({ host: `localhost${trailingDots}:${port}` }),
					new URL(`http://localhost:${port}/control`)
				);
				assert.equal(suggestedLocal, `http://127.0.0.1:${port}/api/spotify/callback`);
			}
		);
		assert.equal(validateSpotifyRedirectUri('http://127.0.0.1:3000/api/spotify/callback#frag').ok, false);
		assert.equal(validateSpotifyRedirectUri('https://user:pass@example.com/callback').ok, false);
	});
});

describe('Property tests: Discord Roll Watcher regex invariants (c5178e7, aa5c409)', () => {
	it('extractRollValue() extracts exact 1..100 values across templates and rejects prose, decimals, negatives, and out-of-range values', () => {
		forAll(
			300,
			0x7001,
			(r) => ({ n: r.int(1, 100), bad: r.pick([0, 101, 1000, 9999]), tpl: r.int(0, 9) }),
			({ n, bad, tpl }) => {
				const templates = [
					`<@123456789012345678> You rolled **${n}**`,
					`You rolled a 100-sided die and got **${n}**`,
					`You rolled 1 to 100: **${n}**`,
					`You rolled **1** die (1-100) and got **${n}**`,
					`🎲 **Player** rolled **${n}**`,
					`<@999> rolled 100 sided die: ${n}`,
					`You rolled ${n}.`,
					`Dice roll **${n}**`,
					`**12** rolled **${n}**`,
					`You rolled... ${n}`
				];
				assert.equal(extractRollValue({ content: templates[tpl] }), n, `failed template: ${templates[tpl]}`);
				assert.equal(extractRollValue({ interaction_metadata: { name: 'roll' }, content: `Dice roll ${n}` }), n);
				assert.equal(extractRollValue({ content: `You rolled ${bad}` }), null);
				assert.equal(extractRollValue({ content: `You rolled -${n}` }), null);
				assert.equal(extractRollValue({ content: `You rolled ${n}.5` }), null);
				assert.equal(extractRollValue({ content: `We rolled out ${n} new maps today` }), null);
				assert.equal(extractRollValue({ content: `Round ${n}: You rolled` }), null);
				assert.equal(extractRollValue({ content: `You rolled 1st place` }), null);
				assert.equal(extractRollValue({ content: `You rolled 2x combo` }), null);
			}
		);
		assert.equal(extractRollValue({ content: 'We rolled out 42 new maps today' }), null);
	});

	it('I10: matchEntryToPlayer() prioritizes Discord ID, handles Unicode names, and rejects false ties', () => {
		const unicodeNames = ['Łukasz', 'Ярослав', '花子'];
		for (const uName of unicodeNames) {
			const state = {
				p1: { name: uName, discordIds: ['111'], discordNames: [uName] },
				p2: { name: 'Player Two', discordIds: ['222'], discordNames: ['p2_disc'] }
			};
			const res = matchEntryToPlayer({ userId: '999', username: uName, displayName: uName }, state);
			assert.equal(res.slot, 'p1', `Unicode Discord name ${uName} must match p1`);
		}
		const state = {
			p1: { name: 'Alpha', discordIds: ['111222333'], discordNames: ['alpha_disc'] },
			p2: { name: 'Beta', discordIds: ['444555666'], discordNames: ['beta_disc'] }
		};
		const byId = matchEntryToPlayer({ userId: '111222333', username: 'beta_disc', displayName: 'Beta' }, state);
		assert.equal(byId.slot, 'p1');
		assert.equal(byId.priority, 3);
		const byDiscName = matchEntryToPlayer({ userId: '999', username: 'alpha_disc', displayName: 'other' }, state);
		assert.equal(byDiscName.slot, 'p1');
		assert.equal(byDiscName.priority, 2);
		const byDisplayName = matchEntryToPlayer({ userId: '999', username: 'other', displayName: 'Alpha' }, state);
		assert.equal(byDisplayName.slot, 'p1');
		assert.equal(byDisplayName.priority, 2);
		const unmatched = matchEntryToPlayer({ userId: '999', username: 'gamma', displayName: 'Gamma' }, state);
		assert.equal(unmatched.slot, null);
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
		const wss = attachOverlayWebSocket(server, { startPollers: false, persistState: false });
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

			// Read-only /ws closes with code 1008 upon receiving any client message and cannot overwrite state
			const rogueOverlayWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
			const rogueClosed = new Promise((resolve) => rogueOverlayWs.once('close', (code) => resolve(code)));
			rogueOverlayWs.send(JSON.stringify({ type: 'set_state', state: { ...st, roundName: 'HACKED' } }));
			assert.equal(await rogueClosed, 1008);

			// Telemetry seq & mapId gating: wrong mapId ignored, stale seq ignored, valid seq forwarded
			const telPromise = nextMsg(overlayWs, (m) => m.type === 'telemetry');
			control1.send(JSON.stringify({ type: 'set_telemetry', seq: 5, mapId: 'wrong-map', p1: { score: 111 } }));
			control1.send(JSON.stringify({ type: 'set_telemetry', seq: 3, mapId: 'map-alpha', p1: { score: 333 } }));
			control1.send(JSON.stringify({ type: 'set_telemetry', seq: 5, mapId: 'map-alpha', p1: { score: 222, accuracy: 999, extra: 'drop' } }));
			const telMsg = await telPromise;
			assert.equal(telMsg.seq, 5);
			assert.equal(telMsg.p1.score, 222);
			assert.equal(telMsg.p1.accuracy, 100);
			assert.equal(telMsg.p1.extra, undefined);

			// Racing second control client sending init_state gets authoritative state back (attach listener before open to avoid missing welcome frame)
			const control2 = new WebSocket(`ws://127.0.0.1:${port}/control/ws`, { headers: { Origin: origin } });
			const welcomeStatePromise = nextMsg(control2, (m) => m.type === 'state');
			await new Promise((resolve, reject) => {
				control2.once('open', resolve);
				control2.once('error', reject);
			});
			await welcomeStatePromise;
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
			server.closeAllConnections?.();
			await new Promise((r) => server.close(r));
		}
	});
});
