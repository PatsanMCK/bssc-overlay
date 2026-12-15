import {
	readJsonConfigCached,
	updateJsonConfigAtomic
} from '$lib/server/jsonConfigStore.mjs';
import { normalizeProtoConfig } from './lightshowConfig';
import type { LightshowProtoConfig } from './types';

const CONFIG_FILENAME = 'proto-waiting.config.json';

type Subscriber = (cfg: LightshowProtoConfig) => void;

const globalObj = globalThis as typeof globalThis & {
	__bsscProtoWaitingSubs?: Set<Subscriber>;
};

function getSubscribers(): Set<Subscriber> {
	if (!globalObj.__bsscProtoWaitingSubs) {
		globalObj.__bsscProtoWaitingSubs = new Set<Subscriber>();
	}
	return globalObj.__bsscProtoWaitingSubs;
}

export async function getProtoWaitingConfig(): Promise<LightshowProtoConfig> {
	const { config } = await readJsonConfigCached(CONFIG_FILENAME, normalizeProtoConfig);
	return config;
}

export async function saveProtoWaitingConfig(incoming: unknown): Promise<LightshowProtoConfig> {
	const next = normalizeProtoConfig(incoming);
	const saved = await updateJsonConfigAtomic(CONFIG_FILENAME, normalizeProtoConfig, () => ({
		...next,
		updatedAtMs: Date.now()
	}));

	for (const listener of getSubscribers()) {
		try {
			listener(saved);
		} catch {
			// Ignore listener errors so remaining subscribers still receive updates
		}
	}

	return saved;
}

export function subscribeProtoWaitingConfig(listener: Subscriber): () => void {
	const subs = getSubscribers();
	subs.add(listener);
	return () => {
		subs.delete(listener);
	};
}
