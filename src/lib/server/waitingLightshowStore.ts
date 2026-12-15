import fs from 'node:fs/promises';
import {
	readJsonConfigCached,
	resolveProjectPath,
	updateJsonConfigAtomic
} from '$lib/server/jsonConfigStore.mjs';
import { normalizeWaitingLightshowConfig } from '$lib/waiting/lightshowConfig';
import type { WaitingLightshowConfig } from '$lib/waiting/types';

const CONFIG_FILENAME = 'waiting-lightshow.config.json';
const LEGACY_PROTO_FILENAME = 'proto-waiting.config.json';

type Subscriber = (cfg: WaitingLightshowConfig) => void;

const globalObj = globalThis as typeof globalThis & {
	__bsscWaitingLightshowSubs?: Set<Subscriber>;
	__bsscWaitingLightshowMigrated?: boolean;
};

function getSubscribers(): Set<Subscriber> {
	if (!globalObj.__bsscWaitingLightshowSubs) {
		globalObj.__bsscWaitingLightshowSubs = new Set<Subscriber>();
	}
	return globalObj.__bsscWaitingLightshowSubs;
}

async function migrateLegacyProtoConfigIfNeeded(): Promise<void> {
	if (globalObj.__bsscWaitingLightshowMigrated) return;
	globalObj.__bsscWaitingLightshowMigrated = true;

	const targetPath = resolveProjectPath(CONFIG_FILENAME);
	try {
		await fs.access(targetPath);
		return;
	} catch {
		// Target file does not exist yet — check legacy proto config
	}

	try {
		const legacyPath = resolveProjectPath(LEGACY_PROTO_FILENAME);
		const raw = await fs.readFile(legacyPath, 'utf8');
		const parsed = normalizeWaitingLightshowConfig(JSON.parse(raw));
		await updateJsonConfigAtomic(CONFIG_FILENAME, normalizeWaitingLightshowConfig, () => parsed);
	} catch {
		// No legacy proto config to migrate
	}
}

export async function getWaitingLightshowConfig(): Promise<WaitingLightshowConfig> {
	await migrateLegacyProtoConfigIfNeeded();
	const { config } = await readJsonConfigCached(CONFIG_FILENAME, normalizeWaitingLightshowConfig);
	return config;
}

export async function saveWaitingLightshowConfig(incoming: unknown): Promise<WaitingLightshowConfig> {
	const next = normalizeWaitingLightshowConfig(incoming);
	const saved = await updateJsonConfigAtomic(
		CONFIG_FILENAME,
		normalizeWaitingLightshowConfig,
		() => ({
			...next,
			updatedAtMs: Date.now()
		})
	);

	for (const listener of getSubscribers()) {
		try {
			listener(saved);
		} catch {
			// Ignore listener errors so remaining subscribers still receive updates
		}
	}

	return saved;
}

export function subscribeWaitingLightshowConfig(listener: Subscriber): () => void {
	const subs = getSubscribers();
	subs.add(listener);
	return () => {
		subs.delete(listener);
	};
}
