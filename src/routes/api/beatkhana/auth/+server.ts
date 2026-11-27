import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { readBeatKhanaConfig, updateBeatKhanaConfig } from '$lib/server/beatkhanaConfig';
import { assertSameOrigin, validateBeatKhanaApiUrl } from '$lib/server/security';

export const POST: RequestHandler = async ({ request, url, fetch }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	try {
		const body = await request.json();
		const grantType = String(body?.grantType || 'authorization_code');
		const urlCheck = validateBeatKhanaApiUrl(body?.apiUrl);
		if (!urlCheck.ok) {
			return json({ error: urlCheck.error }, { status: 400 });
		}
		const apiUrl = urlCheck.apiUrl;

		const { config: savedCfg } = await readBeatKhanaConfig();
		const clientId = String(body?.clientId || savedCfg.oauthClientId || '').trim();
		const clientSecret = String(body?.clientSecret || savedCfg.oauthClientSecret || '').trim();

		if (!clientId) {
			return json({ error: 'Missing BeatKhana! OAuth Client ID' }, { status: 400 });
		}

		const form = new URLSearchParams();
		form.set('grant_type', grantType);

		if (grantType === 'authorization_code') {
			const code = String(body?.code || '').trim();
			const redirectUri = String(body?.redirectUri || '').trim();
			const codeVerifier = String(body?.codeVerifier || '').trim();
			if (!code || !redirectUri) {
				return json({ error: 'Missing authorization code or redirect_uri' }, { status: 400 });
			}
			form.set('code', code);
			form.set('redirect_uri', redirectUri);
			if (codeVerifier) form.set('code_verifier', codeVerifier);
			if (!clientSecret) form.set('client_id', clientId);
		} else if (grantType === 'refresh_token') {
			const refreshToken = String(body?.refreshToken || savedCfg.refreshToken || '').trim();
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

		const res = await fetch(`${apiUrl}/oauth/token`, {
			method: 'POST',
			headers,
			body: form.toString()
		});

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
				{ status: res.status || 401 }
			);
		}

		const accessToken = String(data.access_token);
		const nextRefreshToken = String(data.refresh_token || savedCfg.refreshToken || '');
		await updateBeatKhanaConfig({
			apiUrl,
			oauthClientId: clientId,
			...(clientSecret ? { oauthClientSecret: clientSecret } : {}),
			authToken: accessToken,
			...(nextRefreshToken ? { refreshToken: nextRefreshToken } : {})
		});

		return json({
			accessToken,
			hasRefreshToken: Boolean(nextRefreshToken),
			expiresIn: data.expires_in ?? null,
			scope: data.scope ?? ''
		});
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'BeatKhana! OAuth exchange failed' },
			{ status: 502 }
		);
	}
};
