<script lang="ts" module>
	import type {
		ReplayLightMode,
		ReplaySaberModel,
		ReplaySyncKind
	} from '$lib/replayOptions';

	export type { ReplayLightMode, ReplaySaberModel, ReplaySyncKind };
	export type ReplayPlayerStatus = "connecting" | "waiting" | "loading" | "buffering" | "watching" | "paused" | "reconnecting" | "error";

	export interface ReplayPosition { x: number; y: number; width: number; height: number; }
	export interface ReplayViewerSettings extends Record<string, unknown> {
		renderScale?: number;
		outputWidth?: number;
		outputHeight?: number;
		useMapEnvironment?: boolean;
		preferReplayEnvironment?: boolean;
		overrideEnvironment?: boolean;
		environmentOverrideId?: string;
		staticLights?: boolean;
	}

	export interface ReplayScore {
		songPosition?: number;
		score?: number;
		scoreWithModifiers?: number;
		maxScore?: number;
		maxScoreWithModifiers?: number;
		accuracy?: number;
		combo?: number;
		maxCombo?: number;
		notesMissed?: number;
		badCuts?: number;
		bombHits?: number;
		wallHits?: number;
		playerHealth?: number;
	}

	export interface ReplayPlayer extends ReplayPosition {
		playerId: string;
		id?: string;
		platformIds?: readonly string[];
		visible?: boolean;
		masterVolume?: number;
		hitsoundVolume?: number;
		disableGameUI?: boolean;
		hidePlatform?: boolean;
		lights?: ReplayLightMode;
		saber?: ReplaySaberModel;
		backgroundColor?: string;
		waitingColor?: string;
		waitingText?: string;
		settings?: ReplayViewerSettings;
		score?: ReplayScore | null;
	}

	export interface ReplayPlayerScore {
		id: string;
		playerId: string;
		platformIds: string[];
		time: number;
		score: ReplayScore | null;
	}

	export interface ReplayPlayerState extends ReplayPlayerScore { status: ReplayPlayerStatus; }

	export interface ReplayCompositorState {
		time: number;
		beat: number;
		duration: number;
		playing: boolean;
		mapHash: string | null;
		map: { title: string; subtitle: string; author: string; mapper: string } | null;
		players: ReplayPlayerState[];
	}

	export interface ReplayCompositorProps {
		players: readonly ReplayPlayer[];
		syncKind?: ReplaySyncKind;
		waitSeconds?: number;
		saber?: ReplaySaberModel;
		lights?: ReplayLightMode;
		masterVolume?: number;
		hitsoundVolume?: number;
		disableGameUI?: boolean;
		hidePlatform?: boolean;
		backgroundColor?: string;
		waitingColor?: string;
		waitingText?: string;
		settings?: ReplayViewerSettings;
		scoresById?: Partial<Record<string, ReplayScore | null>>;
		syncScores?: boolean;
		scoreRateHz?: number;
		width?: number;
		height?: number;
		onready?: (ready: boolean) => void;
		onstate?: (state: ReplayCompositorState | null) => void;
		onscores?: (players: ReplayPlayerScore[]) => void;
	}
</script>

<script lang="ts">
	import { onMount, untrack } from "svelte";

	let {
		players,
		syncKind = "slow",
		waitSeconds = 30,
		saber = "beatkhana",
		lights = "static",
		masterVolume = 1,
		hitsoundVolume = 1,
		disableGameUI = false,
		hidePlatform = false,
		backgroundColor = "#000000",
		waitingColor = "rgba(255,255,255,.72)",
		waitingText = "Waiting for replay stream",
		settings = {},
		scoresById,
		syncScores = true,
		scoreRateHz = 0,
		width,
		height,
		onready,
		onstate,
		onscores,
	}: ReplayCompositorProps = $props();

	const viewerOrigin = "https://chroviewer.artemis.shyyluna.dev";
	const src = `${viewerOrigin}/?multiview=true&hideUI=true&isolatedSettings=true&qualityPreset=broadcast&maxFps=60&renderScale=1`;
	let frame = $state<HTMLIFrameElement>();
	let ready = $state(false);
	let lastSrc = "";
	let lastReadyAt = 0;
	let signature = "";
	let layoutSignature = "";
	let configTimer: ReturnType<typeof setTimeout> | undefined;

	function finite(value: number | undefined, fallback: number) {
		return value !== undefined && Number.isFinite(value) ? value : fallback;
	}

	function clamp(value: number | undefined, fallback: number, min: number, max: number) {
		return Math.max(min, Math.min(max, finite(value, fallback)));
	}

	const layoutConfigs = $derived.by(() => {
		const ids = new Set<string>();
		const out = [];
		const limit = Math.min(players.length, 12);
		for (let i = 0; i < limit; i++) {
			const player = players[i];
			const playerId = String(player?.playerId ?? "").trim();
			if (!/^\d+$/.test(playerId)) continue;
			const id = player.id || playerId;
			if (!id || ids.has(id)) continue;
			ids.add(id);
			out.push({
				id,
				playerId,
				platformIds: [...new Set([playerId, ...(player.platformIds ?? [])].map((value) => String(value ?? "").trim()).filter(Boolean))],
				x: finite(player.x, 0),
				y: finite(player.y, 0),
				width: Math.max(1, finite(player.width, 1)),
				height: Math.max(1, finite(player.height, 1)),
				visible: player.visible ?? true,
				masterVolume: clamp(player.masterVolume ?? masterVolume, 1, 0, 1),
				hitsoundVolume: clamp(player.hitsoundVolume ?? hitsoundVolume, 1, 0, 1),
				disableGameUI: player.disableGameUI ?? disableGameUI,
				hidePlatform: player.hidePlatform ?? hidePlatform,
				lights: player.lights ?? lights,
				backgroundColor: player.backgroundColor ?? backgroundColor,
				waitingColor: player.waitingColor ?? waitingColor,
				waitingText: player.waitingText ?? waitingText,
				settings: {
					...settings,
					...player.settings,
					saberModel: player.saber ?? saber,
					compositorSyncType: syncKind,
					compositorWaitSeconds: clamp(waitSeconds, 30, 1, 60),
				}
			});
		}
		return out;
	});
	const configs = $derived.by(() => {
		const inlineById = new Map<string, ReplayScore | null>();
		if (syncScores) {
			for (let i = 0; i < players.length; i++) {
				const p = players[i];
				const id = p.id || String(p.playerId ?? "").trim();
				if (id && !inlineById.has(id)) inlineById.set(id, p.score ?? null);
			}
		}
		return layoutConfigs.map((cfg) => ({
			...cfg,
			score: syncScores ? (scoresById?.[cfg.id] ?? inlineById.get(cfg.id) ?? null) : null
		}));
	});
	const outputWidth = $derived(Math.max(1, finite(width, Math.max(1, ...layoutConfigs.map((player) => player.x + player.width)))));
	const outputHeight = $derived(Math.max(1, finite(height, Math.max(1, ...layoutConfigs.map((player) => player.y + player.height)))));
	const message = $derived({
		type: "beatkhana:multiview-config",
		version: 1,
		players: configs,
		scores: { rateHz: syncScores ? clamp(Math.round(scoreRateHz), 0, 0, 60) : 0 },
	});

	const SCORE_KEYS = [
		"songPosition",
		"score",
		"scoreWithModifiers",
		"maxScore",
		"maxScoreWithModifiers",
		"accuracy",
		"combo",
		"maxCombo",
		"notesMissed",
		"badCuts",
		"bombHits",
		"wallHits",
		"playerHealth",
	] as const satisfies readonly (keyof ReplayScore)[];
	const STATE_NUM_KEYS = ["time", "beat", "duration"] as const;
	const VALID_STATUSES = new Set([
		"connecting",
		"waiting",
		"loading",
		"buffering",
		"watching",
		"paused",
		"reconnecting",
		"error",
	]);

	function buildSignatures(msg: typeof message): { layout: string; full: string } {
		let layout = `${msg.scores.rateHz}`;
		let scorePart = "";
		for (const p of msg.players) {
			layout += `|${p.id}:${p.playerId}:${p.platformIds.join(",")}:${p.x},${p.y},${p.width},${p.height}:${p.visible ? 1 : 0}:${p.masterVolume}:${p.hitsoundVolume}:${p.disableGameUI ? 1 : 0}:${p.hidePlatform ? 1 : 0}:${p.lights}:${p.backgroundColor}:${p.waitingColor}:${p.waitingText}:${p.settings.saberModel}:${p.settings.compositorSyncType}:${p.settings.compositorWaitSeconds}:${p.settings.renderScale ?? ""}:${p.settings.outputWidth ?? ""}:${p.settings.outputHeight ?? ""}:${p.settings.useMapEnvironment ? 1 : 0}:${p.settings.preferReplayEnvironment ? 1 : 0}:${p.settings.overrideEnvironment ? 1 : 0}:${p.settings.environmentOverrideId ?? ""}:${p.settings.staticLights ? 1 : 0}`;
			const sc = p.score;
			scorePart += sc
				? `|${sc.songPosition ?? ""},${sc.score ?? ""},${sc.scoreWithModifiers ?? ""},${sc.maxScore ?? ""},${sc.maxScoreWithModifiers ?? ""},${sc.accuracy ?? ""},${sc.combo ?? ""},${sc.maxCombo ?? ""},${sc.notesMissed ?? ""},${sc.badCuts ?? ""},${sc.wallHits ?? ""},${sc.bombHits ?? ""},${sc.playerHealth ?? ""}`
				: "|_";
		}
		return { layout, full: `${layout}#${scorePart}` };
	}

	function send(force = false, flush = false) {
		if (!ready || !frame?.contentWindow) return;
		const { layout: nextLayout, full: nextSignature } = buildSignatures(message);
		if (!force && signature === nextSignature) return;
		if (!force && !flush && layoutSignature === nextLayout) {
			configTimer ??= setTimeout(() => {
				configTimer = undefined;
				send(false, true);
			}, 100);
			return;
		}
		clearTimeout(configTimer);
		configTimer = undefined;
		signature = nextSignature;
		layoutSignature = nextLayout;
		frame.contentWindow.postMessage($state.snapshot(message), viewerOrigin);
	}

	function isRecord(value: unknown): value is Record<string, unknown> {
		return value !== null && typeof value === "object" && !Array.isArray(value);
	}

	function isScore(value: unknown): value is ReplayScore {
		return isRecord(value) && SCORE_KEYS.every((key) => value[key] === undefined || (typeof value[key] === "number" && Number.isFinite(value[key])));
	}

	function isPlayerScore(value: unknown): value is ReplayPlayerScore {
		return (
			isRecord(value) &&
			typeof value.id === "string" &&
			typeof value.playerId === "string" &&
			Array.isArray(value.platformIds) &&
			value.platformIds.every((id: unknown) => typeof id === "string") &&
			typeof value.time === "number" &&
			Number.isFinite(value.time) &&
			(value.score === null || isScore(value.score))
		);
	}

	function isState(value: Record<string, unknown>): value is Record<string, unknown> & ReplayCompositorState {
		return (
			STATE_NUM_KEYS.every((key) => typeof value[key] === "number" && Number.isFinite(value[key])) &&
			typeof value.playing === "boolean" &&
			(value.mapHash === null || typeof value.mapHash === "string") &&
			(value.map === null || (isRecord(value.map) && typeof value.map.title === "string" && typeof value.map.subtitle === "string" && typeof value.map.author === "string" && typeof value.map.mapper === "string")) &&
			Array.isArray(value.players) &&
			value.players.every(
				(player: unknown) =>
					isPlayerScore(player) &&
					"status" in player &&
					typeof player.status === "string" &&
					VALID_STATUSES.has(player.status),
			)
		);
	}

	function receive(event: MessageEvent<unknown>) {
		if (event.origin !== viewerOrigin || event.source !== frame?.contentWindow || !isRecord(event.data) || event.data.version !== 1) return;
		const data = event.data;
		if (data.type === "beatkhana:multiview-ready") {
			lastReadyAt = performance.now();
			ready = true;
			send(true);
			onready?.(true);
		} else if (ready && data.type === "beatkhana:multiview-state" && isState(data)) {
			onstate?.(data);
			if (syncScores && message.scores.rateHz === 0) onscores?.(data.players);
		} else if (ready && syncScores && data.type === "beatkhana:multiview-scores" && Array.isArray(data.players) && data.players.every(isPlayerScore)) {
			onscores?.(data.players);
		}
	}

	onMount(() => {
		window.addEventListener("message", receive);
		return () => {
			window.removeEventListener("message", receive);
			clearTimeout(configTimer);
			onready?.(false);
			onstate?.(null);
			onscores?.([]);
		};
	});

	$effect(() => {
		if (src !== lastSrc) {
			lastSrc = src;
			ready = false;
			signature = "";
			layoutSignature = "";
		}
	});

	$effect(() => {
		message;
		ready;
		untrack(() => send());
	});
</script>

<div class="replay-compositor" style:width={`${outputWidth}px`} style:height={`${outputHeight}px`} style:background={backgroundColor}>
	<iframe bind:this={frame} title="Synchronized replay compositor" {src} onload={() => { if (!ready || performance.now() - lastReadyAt > 1500) { ready = false; signature = ""; layoutSignature = ""; } }} allow="autoplay; fullscreen"></iframe>
</div>

<style>
	.replay-compositor {
		position: relative;
		overflow: hidden;
	}

	iframe {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		border: 0;
		background: transparent;
		pointer-events: none;
		color-scheme: normal;
	}
</style>
