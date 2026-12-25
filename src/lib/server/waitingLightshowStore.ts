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
	__bsscWaitingLightshowMigrationPromise?: Promise<void> | null;
};

function getSubscribers(): Set<Subscriber> {
	if (!globalObj.__bsscWaitingLightshowSubs) {
		globalObj.__bsscWaitingLightshowSubs = new Set<Subscriber>();
	}
	return globalObj.__bsscWaitingLightshowSubs;
}

async function migrateLegacyProtoConfigIfNeeded(): Promise<void> {
	if (globalObj.__bsscWaitingLightshowMigrated) return;
	if (globalObj.__bsscWaitingLightshowMigrationPromise) {
		return globalObj.__bsscWaitingLightshowMigrationPromise;
	}

	const run = (async () => {
		const targetPath = resolveProjectPath(CONFIG_FILENAME);
		try {
			await fs.access(targetPath);
			globalObj.__bsscWaitingLightshowMigrated = true;
			return;
		} catch {
			// Target file does not exist yet — check legacy proto config
		}

		try {
			const legacyPath = resolveProjectPath(LEGACY_PROTO_FILENAME);
			const raw = await fs.readFile(legacyPath, 'utf8');
			const parsed = normalizeWaitingLightshowConfig(JSON.parse(raw));
			await updateJsonConfigAtomic(
				CONFIG_FILENAME,
				normalizeWaitingLightshowConfig,
				(current: WaitingLightshowConfig, found: boolean) => (found ? current : parsed)
			);
		} catch {
			// No legacy proto config to migrate
		}
		globalObj.__bsscWaitingLightshowMigrated = true;
	})().finally(() => {
		globalObj.__bsscWaitingLightshowMigrationPromise = null;
	});

	globalObj.__bsscWaitingLightshowMigrationPromise = run;
	return run;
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
	globalObj.__bsscWaitingLightshowMigrated = true;

	for (const listener of getSubscribers()) {
		try {
			listener(saved);
		} catch {
			// Ignore listener errors so remaining subscribers still receive updates
		}
	}

	return saved;
}

export function getWaitingLightshowSubscriberCount(): number {
	return getSubscribers().size;
}

export function subscribeWaitingLightshowConfig(listener: Subscriber): () => void {
	const subs = getSubscribers();
	subs.add(listener);
	return () => {
		subs.delete(listener);
	};
}
