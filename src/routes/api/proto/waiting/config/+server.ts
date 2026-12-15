import { json } from '@sveltejs/kit';
import {
	getProtoWaitingConfig,
	saveProtoWaitingConfig
} from '$lib/proto/waiting/serverStore';
import { parseJsonBody } from '$lib/server/security';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const config = await getProtoWaitingConfig();
	return json(config, {
		headers: { 'Cache-Control': 'no-store' }
	});
};

export const PUT: RequestHandler = async ({ request }) => {
	const parsed = await parseJsonBody(request, 256 * 1024);
	if (!parsed.ok) return parsed.response;

	const saved = await saveProtoWaitingConfig(parsed.body);
	return json(saved, {
		headers: { 'Cache-Control': 'no-store' }
	});
};
