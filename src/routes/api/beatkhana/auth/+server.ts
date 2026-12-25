import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { readBeatKhanaConfig, updateBeatKhanaConfig } from '$lib/server/beatkhanaConfig';
import { fetchWithTimeout } from '$lib/server/jsonConfigStore.mjs';
import { parseJsonBody, validateBeatKhanaApiUrl } from '$lib/server/security';

export const POST: RequestHandler = async ({ request, fetch }) => {
	const parsed = await parseJsonBody(request);
	if (!parsed.ok) return parsed.response;
	const body = parsed.body;

	try {
		const { config: savedCfg } = await readBeatKhanaConfig();
		const grantType = String(body.grantType || 'authorization_code');
		const urlCheck = validateBeatKhanaApiUrl(body.apiUrl || savedCfg.apiUrl);
		if (!urlCheck.ok) {
			return json({ error: urlCheck.error }, { status: 400 });
		}
		const apiUrl = urlCheck.apiUrl;
		const savedUrlCheck = validateBeatKhanaApiUrl(savedCfg.apiUrl);
		const savedApiUrl = savedUrlCheck.ok ? savedUrlCheck.apiUrl : 'https://api.beatkhana.com/api';
		const callerOverrodeApiUrl =
			typeof body.apiUrl === 'string' && body.apiUrl.trim().length > 0 && apiUrl !== savedApiUrl;

		const incomingClientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
		const clientId = incomingClientId || String(savedCfg.oauthClientId || '').trim();
		const incomingSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
		// Never attach a previously saved oauthClientSecret to a different clientId (e.g. switching to a public PKCE app)
		const sameClient = !incomingClientId || incomingClientId === String(savedCfg.oauthClientId || '').trim();
		const savedSecret = String(savedCfg.oauthClientSecret || '').trim();
		const savedRefresh = String(savedCfg.refreshToken || '').trim();
		const clientSecret = incomingSecret || (sameClient ? savedSecret : '');

		if (!clientId) {
			return json({ error: 'Missing BeatKhana! OAuth Client ID' }, { status: 400 });
		}

		const form = new URLSearchParams();
		form.set('grant_type', grantType);

		const bodyRefreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
		const usesSavedSecret = !incomingSecret && sameClient && Boolean(savedSecret);
		const usesSavedRefresh =
			grantType === 'refresh_token' && !bodyRefreshToken && sameClient && Boolean(savedRefresh);
		if (callerOverrodeApiUrl && (usesSavedSecret || usesSavedRefresh)) {
			return json(
				{ error: 'Cannot send saved BeatKhana! credentials to a different API URL' },
				{ status: 400 }
			);
		}
		if (grantType === 'authorization_code') {
			const code = String(body.code || '').trim();
			const redirectUri = String(body.redirectUri || '').trim();
			const codeVerifier = String(body.codeVerifier || '').trim();
			if (!code || !redirectUri) {
				return json({ error: 'Missing authorization code or redirect_uri' }, { status: 400 });
			}
			form.set('code', code);
			form.set('redirect_uri', redirectUri);
			if (codeVerifier) form.set('code_verifier', codeVerifier);
			if (!clientSecret) form.set('client_id', clientId);
		} else if (grantType === 'refresh_token') {
			const refreshToken = bodyRefreshToken || (sameClient ? String(savedCfg.refreshToken || '').trim() : '');
			if (!refreshToken) {
				return json({ error: 'Missing refresh_token' }, { status: 400 });
			}
			form.set('refresh_token', refreshToken);
			if (!clientSecret) form.set('client_id', clientId);
		} else {
			return json({ error: `Unsupported grant_type: ${grantType}` }, { status: 400 });
		}

		const headers: Record<string, string> = {
			'Content-Type': 'application/x-www-form-urlencoded'
		};

		if (clientSecret) {
			const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
			headers['Authorization'] = `Basic ${basic}`;
		}

		const res = await fetchWithTimeout(
			`${apiUrl}/oauth/token`,
			{
				method: 'POST',
				headers,
				body: form.toString(),
				redirect: 'error'
			},
			10_000,
			fetch
		);

		const text = await res.text();
		let data: any = null;
		try {
			data = JSON.parse(text);
		} catch {
			data = { error: text.slice(0, 200) };
		}

		if (!res.ok || !data?.access_token) {
			return json(
				{
					error:
						data?.error_description ||
						data?.error ||
						data?.message ||
						`BeatKhana! OAuth token exchange failed (${res.status})`
				},
				{ status: res.ok ? 502 : res.status || 401 }
			);
		}

		const accessToken = String(data.access_token);
		const nextRefreshToken = String(
			data.refresh_token || bodyRefreshToken || (sameClient ? savedCfg.refreshToken : '') || ''
		);
		await updateBeatKhanaConfig(
			{
				apiUrl,
				oauthClientId: clientId,
				...(clientSecret ? { oauthClientSecret: clientSecret } : {}),
				authToken: accessToken,
				...(nextRefreshToken ? { refreshToken: nextRefreshToken } : {})
			},
			{ clearClientSecret: !sameClient && !clientSecret }
		);

		return json({
			accessToken,
			hasRefreshToken: Boolean(nextRefreshToken),
			expiresIn: data.expires_in ?? null,
			scope: data.scope ?? ''
		});
	} catch (err) {
		console.error('[BSSC BeatKhana] OAuth exchange failed:', err);
		return json({ error: 'BeatKhana! OAuth exchange failed' }, { status: 502 });
	}
};
