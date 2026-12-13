import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { forAll, registerSvelteKitLibHooks } from './prop.mjs';

registerSvelteKitLibHooks();

const { createDefaultState } = await import('../src/lib/defaultState.ts');
const { getCornerCasters, getVisibleCasters, MOCK_CASTERS_MEMBERS, shouldShowCastersDock } =
	await import('../src/lib/casters.ts');
const {
	ROLL_DELAYS_MS,
	buildSideSelectRollSchedule,
	computeBreakProgress,
	computeFadeGain,
	computeMatchAggregates,
	computePreviewTargetVolume,
	computeTugOfWar,
	computeWaitingCountdownSec,
	formatReplaysLeftPill,
	formatWaitingCountdown,
	getPoolTier,
	hasReplayToBeat,
	isBreakLive,
	shouldShowPreviewShowcase,
	showProtectCorners
} = await import('../src/lib/overlayLogic.ts');
const {
	applyCurrentFlowStep,
	moveCustomStep,
	removeCustomStep,
	selectFlowPreset,
	toggleProtect,
	undoLastFlowStep
} = await import('../src/lib/control/draftActions.ts');
const {
	buildPlayedResult,
	buildResetOverlay,
	buildSideSelectEvent,
	loadUpcomingMatchIntoWaiting,
	pushMapResult,
	removeHistoryEntry
} = await import('../src/lib/control/matchActions.ts');
const { extendManualBreakTimeout } = await import('../src/lib/control/breakActions.ts');

describe('Property tests: Pure Overlay Logic helpers', () => {
	it('computePreviewTargetVolume & computeFadeGain are bounded in [0, 1] and monotonic', () => {
		forAll(
			200,
			0x8001,
			(r) => ({
				base: r.weirdNumber(),
				showcase: r.weirdNumber(),
				blurred: r.bool(),
				durMs: r.int(100, 2000),
				t1: r.int(0, 1000),
				t2: r.int(1001, 2000)
			}),
			({ base, showcase, blurred, durMs, t1, t2 }) => {
				const vol = computePreviewTargetVolume(base, showcase, blurred);
				assert.ok(Number.isFinite(vol) && vol >= 0 && vol <= 1);
				if (blurred) {
					const normal = computePreviewTargetVolume(base, showcase, false);
					assert.ok(vol <= normal + 1e-12);
				}

				const g1 = computeFadeGain(t1, durMs);
				const g2 = computeFadeGain(t2, durMs);
				assert.ok(g1 >= 0 && g1 <= 1 && g2 >= 0 && g2 <= 1);
				assert.ok(g2 <= g1 + 1e-12, 'fade gain must decrease monotonically over time');
				assert.equal(computeFadeGain(durMs, durMs), 0);
				assert.equal(computeFadeGain(0, durMs), 1);
			}
		);
	});

	it('shouldShowPreviewShowcase triggers on force, elapsed >= delay, or ended (unless delay === 0)', () => {
		assert.equal(
			shouldShowPreviewShowcase({ hasVideo: false, forceShowcase: true, blurAfterSeconds: 20, elapsedSec: 50, ended: true }),
			false
		);
		assert.equal(
			shouldShowPreviewShowcase({ hasVideo: true, forceShowcase: false, blurAfterSeconds: 0, elapsedSec: 100, ended: true }),
			false
		);
		assert.equal(
			shouldShowPreviewShowcase({ hasVideo: true, forceShowcase: false, blurAfterSeconds: 20, elapsedSec: 4, ended: true }),
			true
		);
		assert.equal(
			shouldShowPreviewShowcase({ hasVideo: true, forceShowcase: false, blurAfterSeconds: 20, elapsedSec: 20, ended: false }),
			true
		);
	});

	it('getPoolTier, showProtectCorners, isBreakLive, computeBreakProgress & waiting countdown maintain bounds', () => {
		assert.equal(getPoolTier(4), 'lg');
		assert.equal(getPoolTier(6), 'md');
		assert.equal(getPoolTier(9), 'sm');
		assert.equal(getPoolTier(10), 'xs');

		assert.equal(showProtectCorners({ protectedBy: 'p1', winner: null }), true);
		assert.equal(showProtectCorners({ protectedBy: 'p1', winner: 'p1' }), false);

		forAll(
			200,
			0x8002,
			(r) => ({
				now: 1_700_000_000_000,
				deltaMs: r.int(-300_000, 600_000),
				durSec: r.int(30, 900),
				longOffset: r.bool(0.1) ? 400_000 : 0
			}),
			({ now, deltaMs, durSec, longOffset }) => {
				const endsAt = now + deltaMs;
				const ratio = computeBreakProgress(endsAt, durSec, now);
				assert.ok(Number.isFinite(ratio) && ratio >= 0 && ratio <= 1);
				assert.equal(isBreakLive({ active: true, kind: 'team', endsAtMs: endsAt }, now), deltaMs > 0);
				assert.equal(isBreakLive({ active: true, kind: 'technical', endsAtMs: endsAt }, now), true);

				const sec = computeWaitingCountdownSec(
					{ running: true, remainingSeconds: durSec, startedAtMs: now - 5000, targetTimeMs: endsAt, label: '', scheduledMatchTimeMs: null },
					now
				);
				assert.ok(Number.isInteger(sec) && sec >= 0);
				const fmt = formatWaitingCountdown(sec + longOffset);
				assert.ok(fmt.text.length > 0 && !fmt.text.includes('NaN'));
			}
		);
	});

	it('buildSideSelectRollSchedule always lands on winnerSlot, computeTugOfWar is symmetric, and computeMatchAggregates averages cleanly', () => {
		forAll(
			150,
			0x8003,
			(r) => ({
				winner: r.pick(['p1', 'p2']),
				hasRolls: r.bool(),
				a1: r.int(0, 10000) / 100,
				a2: r.int(0, 10000) / 100
			}),
			({ winner, hasRolls, a1, a2 }) => {
				const sched = buildSideSelectRollSchedule(winner, hasRolls);
				assert.equal(sched.length, ROLL_DELAYS_MS.length);
				assert.equal(sched[sched.length - 1].slot, winner);
				for (const step of sched) {
					if (hasRolls) assert.ok(step.fakeP1 >= 1 && step.fakeP1 <= 100);
					else assert.equal(step.fakeP1, null);
				}

				const tFwd = computeTugOfWar(a1, a2, true);
				const tRev = computeTugOfWar(a2, a1, true);
				assert.ok(Math.abs(tFwd.p1Width - tRev.p2Width) < 1e-9);
				assert.ok(Math.abs(tFwd.p2Width - tRev.p1Width) < 1e-9);
				assert.ok(tFwd.p1Width >= 0 && tFwd.p1Width <= 50);
			}
		);

		assert.equal(hasReplayToBeat({ toBeatAccuracy: 0, toBeatScore: 100_000 }), true);
		assert.equal(hasReplayToBeat({ toBeatAccuracy: 0, toBeatScore: 0 }), false);
		assert.equal(formatReplaysLeftPill(2, 1), '1 Replay Left');
		assert.equal(formatReplaysLeftPill(2, 2), '2 Replays Left');
		assert.equal(formatReplaysLeftPill(1, 1), 'No Replays Left');

		const agg = computeMatchAggregates([
			{ p1: { accuracy: 96, score: 1, misses: 1, badCuts: 0, fullCombo: false }, p2: { accuracy: 98, score: 2, misses: 0, badCuts: 0, fullCombo: true } },
			{ p1: { accuracy: 94, score: 1, misses: 2, badCuts: 0, fullCombo: false }, p2: { accuracy: 94, score: 1, misses: 0, badCuts: 0, fullCombo: true } }
		]);
		assert.equal(agg.p1.avgAcc, 95);
		assert.equal(agg.p1.misses, 3);
		assert.equal(agg.p2.fcs, 2);
	});
});

describe('Control Desk action modules & Casters mock isolation', () => {
	it('selectFlowPreset preserves BeatKhana signatures and undoLastFlowStep densely reindexes picks', () => {
		const st = createDefaultState();
		st.beatkhana.enabled = true;
		st.draftFlow.bkMatchGuid = 'bk-match-1';
		st.draftFlow.bkFlowSignature = 's1b,s2b,s1p,s2p';
		st.draftFlow.bkMapActionCount = 3;
		st.draftFlow.manualProtectsDone = true;

		const sel = selectFlowPreset(st, 'bo5-7maps');
		assert.equal(sel.ok, true);
		assert.equal(st.draftFlow.bkMatchGuid, 'bk-match-1');
		assert.equal(st.draftFlow.bkFlowSignature, 's1b,s2b,s1p,s2p');
		assert.equal(st.draftFlow.bkMapActionCount, 3);
		assert.equal(st.draftFlow.manualProtectsDone, true);

		// Simulate picks with a gap in pickOrder, then undo another step -> reindexPickedMaps keeps 1..K
		const st2 = createDefaultState();
		selectFlowPreset(st2, 'bo3-5maps');
		st2.draftFlow.steps = [
			{ actor: 'p1', action: 'pick' },
			{ actor: 'p2', action: 'pick' },
			{ actor: 'p1', action: 'pick' }
		];
		applyCurrentFlowStep(st2, st2.maps[0].id);
		st2.maps[0].pickOrder = 5; // simulated non-contiguous order
		applyCurrentFlowStep(st2, st2.maps[1].id);
		const undone = undoLastFlowStep(st2);
		assert.equal(undone.undone, true);
		assert.equal(st2.maps[0].pickOrder, 1);
		assert.equal(st2.activeMapId, st2.maps[0].id);
		assert.equal(st2.preview.mapId, st2.maps[0].id);

		// Verify protect toggle + custom steps round-trip cleanly
		const protRes = toggleProtect(st2, st2.maps[2].id, 'p2');
		assert.ok(protRes.announcedProtect);
		moveCustomStep(st2, 1, -1);
		removeCustomStep(st2, 2);
	});

	it('removeHistoryEntry clears stale currentResult when removing last entry and guards invalid index', () => {
		const st = createDefaultState();
		st.activeMapId = st.maps[1].id;
		const res = buildPlayedResult(
			st,
			st.maps[0].id,
			{
				p1: { accuracy: 97.5, score: 650000, misses: 0, badCuts: 0, fullCombo: true },
				p2: { accuracy: 95.1, score: 600000, misses: 2, badCuts: 1, fullCombo: false }
			},
			'auto'
		);
		pushMapResult(st, res, { addPoint: true, switchScene: false });
		assert.equal(st.p1.score, 1);
		assert.equal(st.mapEnd.history.length, 1);
		assert.equal(st.mapEnd.currentResult.mapId, st.maps[0].id);

		assert.equal(removeHistoryEntry(st, 99), false);
		assert.equal(removeHistoryEntry(st, 0), true);
		assert.equal(st.p1.score, 0);
		assert.equal(st.mapEnd.history.length, 0);
		assert.equal(st.mapEnd.currentResult.mapId, st.maps[1].id);
		assert.equal(st.mapEnd.currentResult.p1.score, 0);
	});

	it('extendManualBreakTimeout refuses BeatKhana-owned breaks and inactive timers', () => {
		const st = createDefaultState();
		assert.equal(extendManualBreakTimeout(st, 60).ok, false);

		st.breakTimeout = {
			active: true,
			guid: 'bk-1',
			kind: 'team',
			callerSlot: 'p1',
			callerName: 'P1',
			callerAvatar: '',
			durationSeconds: 300,
			startedAtMs: Date.now(),
			endsAtMs: Date.now() + 300_000,
			source: 'beatkhana'
		};
		const bkExtend = extendManualBreakTimeout(st, 60);
		assert.equal(bkExtend.ok, false);
		assert.equal(st.breakTimeout.durationSeconds, 300);

		st.breakTimeout.source = 'manual';
		const manualExtend = extendManualBreakTimeout(st, 60);
		assert.equal(manualExtend.ok, true);
		assert.equal(st.breakTimeout.durationSeconds, 360);
	});

	it('buildSideSelectEvent tags source="manual", loadUpcomingMatchIntoWaiting resets replays, and mock casters isolate real slots', () => {
		const st = createDefaultState();
		const ev = buildSideSelectEvent(st, 'p1', { status: 'ready', p1Roll: null, p2Roll: null, unmatched: [], updatedAtMs: 0, error: null });
		assert.equal(ev.source, 'manual');

		st.p1.replaysRemaining = 0;
		const loaded = loadUpcomingMatchIntoWaiting(st, {
			maxScore: 3,
			matchType: 'Quarterfinals',
			teams: [
				{ teamGuid: 't1', teamIndex: 0, points: 0, team: { guid: 't1', name: 'One', seed: 1 } },
				{ teamGuid: 't2', teamIndex: 1, points: 0, team: { guid: 't2', name: 'Two', seed: 4 } }
			]
		});
		assert.equal(loaded.loaded, true);
		assert.equal(st.roundName, 'Quarterfinals');
		assert.equal(st.bestOf, 5);
		assert.equal(st.p1.replaysRemaining, 1);

		const reset = buildResetOverlay(st);
		assert.equal(reset.sceneSeq, st.sceneSeq + 1);
		assert.equal(reset.beatkhana.swapSides, false);

		// Casters mock mode ignores real excludedUserIds and slot1/slot2 overrides
		const casterCfg = {
			cornerEnabled: true,
			cornerScenes: ['waiting'],
			mockEnabled: true,
			excludedUserIds: [MOCK_CASTERS_MEMBERS[0].id, 'real-1'],
			slot1UserId: 'real-2',
			slot2UserId: MOCK_CASTERS_MEMBERS[1].id,
			headline: '',
			subtitle: ''
		};
		assert.deepEqual(getVisibleCasters(undefined, casterCfg), MOCK_CASTERS_MEMBERS);
		assert.deepEqual(getCornerCasters(undefined, casterCfg), MOCK_CASTERS_MEMBERS.slice(0, 2));
		assert.equal(shouldShowCastersDock(undefined, casterCfg, 'waiting'), true);
	});
});
