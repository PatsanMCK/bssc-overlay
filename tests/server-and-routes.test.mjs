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
const {
	isAllowedSameOriginHeaders,
	isValidProxySecret,
	resolveProjectPath,
	updateJsonConfigAtomic
} = await import('../src/lib/server/jsonConfigStore.mjs');
const {
	isPublicOverlayRequest,
	parseJsonBody,
	validateBeatKhanaApiUrl,
	validateBeatKhanaWsUrl
} = await import('../src/lib/server/security.ts');
const { extractRollValue } = await import('../src/lib/server/discordRollWatcher.mjs');
const { escapeDiscordMarkdown, handleOverlayStateForDiscordAnnouncer } = await import(
	'../src/lib/server/discordAnnouncer.mjs'
);
const { attachOverlayWebSocket, sanitizeIncomingState } = await import('../src/lib/server/wsBridge.mjs');
const {
	sanitizeMediaUrl,
	validateBeatKhanaClientUrl,
	validateSpotifyAuthorizeUrl
} = await import('../src/lib/mediaUrl.ts');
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
		const tmpFile = `.tmp-test-config-${process.pid}-${Date.now()}.json`;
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

	it('escapeDiscordMarkdown neutralizes markdown metacharacters + masked links, and manual/cold-start SideSelect skips auto-announce', () => {
		forAll(
			100,
			0x9001,
			(r) => `${r.str(4)}*_\`~|<>[]()\n\\${r.str(4)}`,
			(raw) => {
				const escaped = escapeDiscordMarkdown(raw);
				assert.ok(!/[\r\n]/.test(escaped));
				assert.ok(!/(?<!\\)[*_`~|<>\[\]()]/.test(escaped), `unescaped metachar in: ${escaped}`);
			}
		);
		const linkEscaped = escapeDiscordMarkdown('[Click](https://evil.example)');
		assert.equal(linkEscaped, '\\[Click\\]\\(https://evil.example\\)');

		const rt = globalThis.__bsscDiscordAnnouncerRuntime;
		const prevKey = rt?.lastAnnouncedKey ?? null;
		const st = createDefaultState();
		st.lastSideSelectEvent = {
			seq: 99,
			winnerSlot: 'p1',
			p1Name: 'A',
			p2Name: 'B',
			roundName: 'Finals',
			source: 'manual'
		};
		handleOverlayStateForDiscordAnnouncer(st, createDefaultState());
		assert.equal(globalThis.__bsscDiscordAnnouncerRuntime?.lastAnnouncedKey ?? null, prevKey);

		// Cold-start (prevState === null) must also skip re-announcing historical BeatKhana events
		st.lastSideSelectEvent.source = 'beatkhana';
		handleOverlayStateForDiscordAnnouncer(st, null);
		assert.equal(globalThis.__bsscDiscordAnnouncerRuntime?.lastAnnouncedKey ?? null, prevKey);
	});

	it('Discord roll regex completes in linear time on pathological dot sequences (ReDoS regression)', () => {
		const t0 = performance.now();
		assert.equal(extractRollValue({ content: 'rolled' + '.'.repeat(30) + 'x' }), null);
		assert.equal(extractRollValue({ content: 'result' + '.'.repeat(30) + 'x' }), null);
		const elapsedMs = performance.now() - t0;
		assert.ok(elapsedMs < 50, `ReDoS regression: extractRollValue took ${elapsedMs.toFixed(1)}ms`);
	});

	it('security helpers enforce validateBeatKhanaWsUrl, isValidProxySecret, isPublicOverlayRequest, TRUST_PROXY, and Content-Type 415', async () => {
		// validateBeatKhanaWsUrl
		assert.equal(validateBeatKhanaWsUrl('wss://wss.beatkhana.com').ok, true);
		assert.equal(validateBeatKhanaWsUrl('wss://evil.example').ok, false);
		assert.equal(validateBeatKhanaWsUrl('ws://wss.beatkhana.com').ok, false);
		assert.equal(validateBeatKhanaWsUrl('wss://user:pass@wss.beatkhana.com').ok, false);
		const prevCustom = process.env.ALLOW_CUSTOM_BK_API_HOSTS;
		try {
			delete process.env.ALLOW_CUSTOM_BK_API_HOSTS;
			assert.equal(validateBeatKhanaWsUrl('ws://127.0.0.1:8080').ok, false);
			process.env.ALLOW_CUSTOM_BK_API_HOSTS = '1';
			assert.equal(validateBeatKhanaWsUrl('ws://127.0.0.1:8080').ok, true);
		} finally {
			if (prevCustom === undefined) delete process.env.ALLOW_CUSTOM_BK_API_HOSTS;
			else process.env.ALLOW_CUSTOM_BK_API_HOSTS = prevCustom;
		}

		// isValidProxySecret
		const prevSecret = process.env.BSSC_PROXY_SECRET;
		try {
			delete process.env.BSSC_PROXY_SECRET;
			assert.equal(isValidProxySecret({}), true);
			process.env.BSSC_PROXY_SECRET = 'top-secret-proxy-token';
			assert.equal(isValidProxySecret({}), false);
			assert.equal(isValidProxySecret({ 'x-bssc-proxy-secret': 'wrong-token' }), false);
			assert.equal(isValidProxySecret({ 'x-bssc-proxy-secret': 'top-secret-proxy-token' }), true);
			assert.equal(isValidProxySecret(new Headers({ 'X-BSSC-Proxy-Secret': 'top-secret-proxy-token' })), true);
		} finally {
			if (prevSecret === undefined) delete process.env.BSSC_PROXY_SECRET;
			else process.env.BSSC_PROXY_SECRET = prevSecret;
		}

		// isPublicOverlayRequest
		assert.equal(isPublicOverlayRequest('/overlay', 'GET'), true);
		assert.equal(isPublicOverlayRequest('/api/previews', 'GET'), true);
		assert.equal(isPublicOverlayRequest('/api/waiting/config', 'GET'), true);
		assert.equal(isPublicOverlayRequest('/api/waiting/events', 'GET'), true);
		assert.equal(isPublicOverlayRequest('/api/waiting/config', 'PUT'), false);
		assert.equal(isPublicOverlayRequest('/control', 'GET'), false);
		assert.equal(isPublicOverlayRequest('/api/beatkhana/config', 'GET'), false);

		// TRUST_PROXY gating & sec-fetch-site: same-site rejection
		const prevTrust = process.env.TRUST_PROXY;
		try {
			delete process.env.TRUST_PROXY;
			assert.equal(
				isAllowedSameOriginHeaders({
					origin: 'https://overlay.example.com',
					secFetchSite: 'same-origin',
					host: '127.0.0.1:3001',
					forwardedHost: 'overlay.example.com',
					forwardedProto: 'https',
					urlHost: '127.0.0.1:3001',
					urlProtocol: 'http:'
				}),
				false
			);
			process.env.TRUST_PROXY = '1';
			assert.equal(
				isAllowedSameOriginHeaders({
					origin: 'https://overlay.example.com',
					secFetchSite: 'same-origin',
					host: '127.0.0.1:3001',
					forwardedHost: 'overlay.example.com',
					forwardedProto: 'https',
					urlHost: '127.0.0.1:3001',
					urlProtocol: 'http:'
				}),
				true
			);
			assert.equal(
				isAllowedSameOriginHeaders({
					origin: 'https://overlay.example.com',
					secFetchSite: 'same-site',
					host: 'overlay.example.com',
					urlHost: 'overlay.example.com',
					urlProtocol: 'https:'
				}),
				false
			);
		} finally {
			if (prevTrust === undefined) delete process.env.TRUST_PROXY;
			else process.env.TRUST_PROXY = prevTrust;
		}

		// parseJsonBody returns 415 when Content-Type is missing or non-JSON
		const noCtReq = new Request('https://example.com/api', { method: 'POST', body: '{"ok":true}' });
		const noCtRes = await parseJsonBody(noCtReq);
		assert.equal(noCtRes.ok, false);
		if (!noCtRes.ok) assert.equal(noCtRes.response.status, 415);

		const textReq = new Request('https://example.com/api', {
			method: 'POST',
			headers: { 'content-type': 'text/plain' },
			body: '{"ok":true}'
		});
		const textRes = await parseJsonBody(textReq);
		assert.equal(textRes.ok, false);
		if (!textRes.ok) assert.equal(textRes.response.status, 415);

		const okReq = new Request('https://example.com/api', {
			method: 'POST',
			headers: { 'content-type': 'application/json; charset=utf-8' },
			body: '{"ok":true}'
		});
		const okRes = await parseJsonBody(okReq);
		assert.equal(okRes.ok, true);
	});

	it('mediaUrl.ts sanitizes URLs and validates BeatKhana & Spotify client URLs', () => {
		assert.equal(sanitizeMediaUrl('javascript:alert(1)', '/fb.png'), '/fb.png');
		assert.equal(sanitizeMediaUrl('data:image/svg+xml;base64,PHN2Zz4=', '/fb.png', { allowRasterDataUri: true }), '/fb.png');
		assert.equal(sanitizeMediaUrl('//evil.example/a.png', '/fb.png'), '/fb.png');
		assert.equal(sanitizeMediaUrl('http://192.168.1.1/a.png', '/fb.png'), '/fb.png');
		assert.equal(sanitizeMediaUrl(12345, '/fb.png'), '/fb.png');
		assert.equal(sanitizeMediaUrl('/pools/cover.png', '/fb.png'), '/pools/cover.png');
		assert.equal(sanitizeMediaUrl('https://cdn.beatsaver.com/a.jpg', '/fb.png'), 'https://cdn.beatsaver.com/a.jpg');
		assert.equal(sanitizeMediaUrl('http://127.0.0.1:3000/a.png', '/fb.png'), 'http://127.0.0.1:3000/a.png');
		const pngData = 'data:image/png;base64,iVBORw0KGgo=';
		assert.equal(sanitizeMediaUrl(pngData, '/fb.png'), '/fb.png');
		assert.equal(sanitizeMediaUrl(pngData, '/fb.png', { allowRasterDataUri: true }), pngData);
		assert.equal(
			sanitizeMediaUrl(`data:image/png;base64,${'A'.repeat(200)}`, '/fb.png', {
				allowRasterDataUri: true,
				maxDataUriBytes: 32
			}),
			'/fb.png'
		);

		assert.equal(validateBeatKhanaClientUrl('https://api.beatkhana.com/api/', 'api').ok, true);
		assert.equal(validateBeatKhanaClientUrl('javascript:alert(1)//', 'api').ok, false);
		assert.equal(validateBeatKhanaClientUrl('https://evil.example/api', 'api').ok, false);
		assert.equal(validateBeatKhanaClientUrl('wss://wss.beatkhana.com', 'ws').ok, true);
		assert.equal(validateBeatKhanaClientUrl('ws://evil.example', 'ws').ok, false);
		assert.equal(validateBeatKhanaClientUrl('ws://localhost:3000', 'ws').ok, true);

		assert.equal(validateSpotifyAuthorizeUrl('https://accounts.spotify.com/authorize?client_id=1') !== null, true);
		assert.equal(validateSpotifyAuthorizeUrl('https://evil.example/authorize'), null);
		assert.equal(validateSpotifyAuthorizeUrl('javascript:alert(1)'), null);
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

	it('enforces CSWSH /ws origin check, 404 unknown upgrades, BSSC_PROXY_SECRET, state prototype stripping & casters validation', async () => {
		// Unit checks on sanitizeIncomingState
		assert.equal(sanitizeIncomingState({}), null);
		const protoPayload = JSON.parse('{"version":1,"scene":"waiting","p1":{"__proto__":{"polluted":true},"name":"A"},"p2":{"name":"B"},"constructor":{"bad":1}}');
		const cleaned = sanitizeIncomingState(protoPayload);
		assert.ok(cleaned);
		assert.equal(Object.prototype.hasOwnProperty.call(cleaned, 'constructor'), false);
		assert.equal(Object.prototype.hasOwnProperty.call(cleaned.p1, '__proto__'), false);
		assert.equal(({}).polluted, undefined);

		const server = http.createServer((_req, res) => res.end('ok'));
		const wss = attachOverlayWebSocket(server, {
			startPollers: false,
			persistState: false,
			rejectUnknownUpgrade: true
		});
		await new Promise((r) => server.listen(0, '127.0.0.1', r));
		const { port } = server.address();
		const origin = `http://127.0.0.1:${port}`;

		const expectUpgradeStatus = (url, headers = {}) =>
			new Promise((resolve, reject) => {
				const ws = new WebSocket(url, { headers });
				ws.once('unexpected-response', (_req, res) => {
					ws.terminate();
					resolve(res.statusCode);
				});
				ws.once('open', () => {
					ws.terminate();
					resolve(101);
				});
				ws.once('error', (err) => {
					if (/Unexpected server response: (\d+)/.test(err.message)) {
						resolve(Number(RegExp.$1));
					} else {
						reject(err);
					}
				});
			});

		const prevSecret = process.env.BSSC_PROXY_SECRET;
		try {
			// Cross-origin /ws rejected (CSWSH)
			assert.equal(await expectUpgradeStatus(`ws://127.0.0.1:${port}/ws`, { Origin: 'https://evil.example' }), 403);
			// Unknown upgrade path returns 404 instead of leaking socket
			assert.equal(await expectUpgradeStatus(`ws://127.0.0.1:${port}/unknown-ws`, { Origin: origin }), 404);

			// BSSC_PROXY_SECRET enforces auth on /control/ws while leaving /ws accessible to OBS
			process.env.BSSC_PROXY_SECRET = 'ws-proxy-secret-123';
			assert.equal(await expectUpgradeStatus(`ws://127.0.0.1:${port}/control/ws`, { Origin: origin }), 403);
			assert.equal(
				await expectUpgradeStatus(`ws://127.0.0.1:${port}/control/ws`, {
					Origin: origin,
					'X-BSSC-Proxy-Secret': 'wrong'
				}),
				403
			);
			assert.equal(await expectUpgradeStatus(`ws://127.0.0.1:${port}/ws`, { Origin: origin }), 101);

			// Valid secret connects /control/ws and sanitizes malformed set_casters_live
			const overlayWs = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: origin } });
			await new Promise((r, j) => {
				overlayWs.once('open', r);
				overlayWs.once('error', j);
			});
			const controlWs = new WebSocket(`ws://127.0.0.1:${port}/control/ws`, {
				headers: { Origin: origin, 'X-BSSC-Proxy-Secret': 'ws-proxy-secret-123' }
			});
			await new Promise((r, j) => {
				controlWs.once('open', r);
				controlWs.once('error', j);
			});

			const castersPromise = new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('Timed out waiting for casters_live')), 1500);
				overlayWs.on('message', (buf) => {
					const m = JSON.parse(String(buf));
					if (m.type === 'casters_live') {
						clearTimeout(timer);
						resolve(m);
					}
				});
			});
			controlWs.send(JSON.stringify({ type: 'set_casters_live', live: { members: 'not-an-array', enabled: true } }));
			const castersMsg = await castersPromise;
			assert.deepEqual(castersMsg.live.members, []);

			overlayWs.terminate();
			controlWs.terminate();
		} finally {
			if (prevSecret === undefined) delete process.env.BSSC_PROXY_SECRET;
			else process.env.BSSC_PROXY_SECRET = prevSecret;
			for (const c of wss.clients) c.terminate();
			wss.close();
			server.closeAllConnections?.();
			await new Promise((r) => server.close(r));
		}
	});
});
