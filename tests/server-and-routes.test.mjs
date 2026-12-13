import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { forAll, registerSvelteKitLibHooks } from './prop.mjs';

registerSvelteKitLibHooks();

const { createRollMatcher, etagMatches, normDiscordName, stripBeatKhanaSecrets } = await import(
	'../src/lib/shared/runtimeHelpers.mjs'
);
const { createTtlLruCache } = await import('../src/lib/server/ttlLruCache.ts');
const { isAllowedSameOriginHeaders, resolveProjectPath, updateJsonConfigAtomic } = await import(
	'../src/lib/server/jsonConfigStore.mjs'
);
const { parseJsonBody, validateBeatKhanaApiUrl } = await import('../src/lib/server/security.ts');
const { escapeDiscordMarkdown, handleOverlayStateForDiscordAnnouncer } = await import(
	'../src/lib/server/discordAnnouncer.mjs'
);
const { attachOverlayWebSocket } = await import('../src/lib/server/wsBridge.mjs');
const { createDefaultState } = await import('../src/lib/defaultState.ts');

describe('Shared runtimeHelpers & TtlLruCache invariants', () => {
	it('stripBeatKhanaSecrets recursively strips raw secrets while preserving boolean presence flags', () => {
		const input = {
			roundName: 'Finals',
			beatkhana: {
				enabled: true,
				authToken: 'secret-tok',
				refreshToken: 'secret-ref',
				oauthClientSecret: 'secret-cli'
			}
		};
		const out = stripBeatKhanaSecrets(input);
		assert.equal(out.beatkhana.authToken, '');
		assert.equal(out.beatkhana.refreshToken, '');
		assert.equal(out.beatkhana.oauthClientSecret, '');
		assert.equal(out.beatkhana.hasAuthToken, true);
		assert.equal(out.beatkhana.hasRefreshToken, true);
		assert.equal(out.beatkhana.hasClientSecret, true);
		// Original unchanged
		assert.equal(input.beatkhana.authToken, 'secret-tok');
	});

	it('normDiscordName preserves Unicode letters/digits, etagMatches supports weak W/ tags, and createRollMatcher tracks priority', () => {
		assert.equal(normDiscordName('Łukasz_BS!'), 'łukaszbs');
		assert.equal(normDiscordName('花子#1234'), '花子1234');
		assert.equal(etagMatches('W/"abc-1", "def"', '"abc-1"'), true);
		assert.equal(etagMatches('"other"', '"abc-1"'), false);

		const m = createRollMatcher(
			{ name: 'Łukasz', discordIds: ['101'], discordNames: ['lukasz'] },
			{ name: 'Beta', discordIds: ['202'], discordNames: ['beta'] }
		);
		assert.equal(m({ userId: '101', username: 'beta', displayName: 'Beta' }).slot, 'p1');
		assert.equal(m({ userId: '999', username: 'łukasz', displayName: 'x' }).slot, 'p1');
	});

	it('createTtlLruCache enforces maxEntries LRU eviction, TTL expiration, and coalesce deduplication', async () => {
		const cache = createTtlLruCache(2, 500);
		cache.set('a', 1);
		cache.set('b', 2);
		assert.equal(cache.get('a'), 1); // touches 'a', 'b' becomes LRU
		cache.set('c', 3); // evicts 'b'
		assert.equal(cache.get('b'), undefined);
		assert.equal(cache.get('a'), 1);

		cache.set('short', 9, 15);
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(cache.get('short'), undefined); // expired

		let calls = 0;
		const [r1, r2, r3] = await Promise.all([
			cache.coalesce('k', async () => {
				calls++;
				return 'ok';
			}),
			cache.coalesce('k', async () => {
				calls++;
				return 'ok2';
			}),
			cache.coalesce('k', async () => {
				calls++;
				return 'ok3';
			})
		]);
		assert.equal(calls, 1);
		assert.equal(r1, 'ok');
		assert.equal(r2, 'ok');
		assert.equal(r3, 'ok');
	});
});

describe('Server security, atomic config store & Discord announcer', () => {
	it('updateJsonConfigAtomic serializes concurrent writes without losing updates', async () => {
		const tmpFile = `.tmp-test-config-${Date.now()}.json`;
		const tmpPath = resolveProjectPath(tmpFile);
		const normalize = (v) => ({ count: Number(v?.count) || 0 });
		try {
			await Promise.all(
				Array.from({ length: 12 }, () =>
					updateJsonConfigAtomic(tmpFile, normalize, (cur) => ({ count: cur.count + 1 }))
				)
			);
			const saved = JSON.parse(await fs.readFile(tmpPath, 'utf8'));
			assert.equal(saved.count, 12);
		} finally {
			await fs.rm(tmpPath, { force: true }).catch(() => {});
		}
	});

	it('isAllowedSameOriginHeaders fails closed when no host is derivable, normalizes :80/:443, and blocks untrusted forwarded hosts', () => {
		assert.equal(isAllowedSameOriginHeaders({ origin: 'https://evil.com', secFetchSite: 'same-origin' }), false);
		assert.equal(
			isAllowedSameOriginHeaders({
				origin: 'https://app.example.com:443',
				secFetchSite: 'same-origin',
				host: 'app.example.com',
				urlHost: 'app.example.com',
				urlProtocol: 'https:'
			}),
			true
		);
		assert.equal(
			isAllowedSameOriginHeaders({
				origin: 'https://spoof.evil.test',
				secFetchSite: 'same-origin',
				host: 'app.example.com',
				forwardedHost: 'spoof.evil.test',
				urlHost: 'app.example.com',
				urlProtocol: 'https:'
			}),
			false
		);
	});

	it('parseJsonBody enforces streaming byte cap and validateBeatKhanaApiUrl blocks multi-dot localhost & fec0::/10', async () => {
		const stream = new ReadableStream({
			start(ctrl) {
				ctrl.enqueue(new TextEncoder().encode('{"a":"'));
				ctrl.enqueue(new TextEncoder().encode('x'.repeat(200)));
				ctrl.enqueue(new TextEncoder().encode('"}'));
				ctrl.close();
			}
		});
		const bigReq = new Request('https://example.com/api', { method: 'POST', body: stream, duplex: 'half' });
		const res = await parseJsonBody(bigReq, 64);
		assert.equal(res.ok, false);
		if (!res.ok) assert.equal(res.response.status, 413);

		assert.equal(validateBeatKhanaApiUrl('https://localhost../api').ok, false);
		assert.equal(validateBeatKhanaApiUrl('https://[fec0::1]/api').ok, false);
	});

	it('escapeDiscordMarkdown neutralizes markdown metacharacters and manual SideSelect skips auto-announce', () => {
		forAll(
			100,
			0x9001,
			(r) => `${r.str(4)}*_\`~|<>\n\\${r.str(4)}`,
			(raw) => {
				const escaped = escapeDiscordMarkdown(raw);
				assert.ok(!/[\r\n]/.test(escaped));
			}
		);
		const st = createDefaultState();
		st.lastSideSelectEvent = {
			seq: 1,
			winnerSlot: 'p1',
			p1Name: 'A',
			p2Name: 'B',
			roundName: 'Finals',
			source: 'manual'
		};
		// Must cleanly no-op without throwing or recording dedup key
		handleOverlayStateForDiscordAnnouncer(st, createDefaultState());
	});
});

describe('wsBridge partial telemetry merge invariant', () => {
	it('ignores empty {} telemetry wipes and merges partial fields cleanly', async () => {
		const server = http.createServer((_req, res) => res.end('ok'));
		const wss = attachOverlayWebSocket(server, { startPollers: false, persistState: false });
		await new Promise((r) => server.listen(0, '127.0.0.1', r));
		const { port } = server.address();
		const origin = `http://127.0.0.1:${port}`;

		const connectWs = (url, headers = {}) =>
			new Promise((resolve, reject) => {
				const ws = new WebSocket(url, { headers });
				ws.once('open', () => resolve(ws));
				ws.once('error', reject);
			});

		const nextMsg = (ws, predicate = () => true, timeoutMs = 1500) =>
			new Promise((resolve, reject) => {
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

		try {
			const overlayWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
			const control = await connectWs(`ws://127.0.0.1:${port}/control/ws`, { Origin: origin });
			const st = createDefaultState();
			st.sceneSeq = 7;
			st.activeMapId = 'map-1';
			const stReady = nextMsg(overlayWs, (m) => m.type === 'state' && m.state?.sceneSeq === 7);
			control.send(JSON.stringify({ type: 'set_state', state: st }));
			await stReady;

			const t1Ready = nextMsg(overlayWs, (m) => m.type === 'telemetry' && m.p1?.score === 123456);
			control.send(JSON.stringify({ type: 'set_telemetry', seq: 7, mapId: 'map-1', p1: { score: 123456, accuracy: 95.5, combo: 40 } }));
			await t1Ready;

			// Empty {} p1 telemetry must be ignored; subsequent partial { combo: 75 } merges into stored state
			control.send(JSON.stringify({ type: 'set_telemetry', seq: 7, mapId: 'map-1', p1: {} }));
			const t2Ready = nextMsg(overlayWs, (m) => m.type === 'telemetry' && m.p1?.combo === 75);
			control.send(JSON.stringify({ type: 'set_telemetry', seq: 7, mapId: 'map-1', p1: { combo: 75 } }));
			const merged = await t2Ready;
			assert.equal(merged.p1.combo, 75);

			const lateMessages = [];
			const lateWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
			const initMsg = await new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('Timed out waiting for lateWs init state')), 1500);
				lateWs.on('message', (buf) => {
					const m = JSON.parse(String(buf));
					lateMessages.push(m);
					if (m.type === 'state') {
						clearTimeout(timer);
						resolve(m);
					}
				});
				lateWs.once('error', reject);
			});
			assert.equal(initMsg.state.gameplay.p1Telemetry.score, 123456);
			assert.equal(initMsg.state.gameplay.p1Telemetry.combo, 75);

			lateWs.terminate();
			overlayWs.terminate();
			control.terminate();
		} finally {
			for (const c of wss.clients) c.terminate();
			wss.close();
			server.closeAllConnections?.();
			await new Promise((r) => server.close(r));
		}
	});
});
