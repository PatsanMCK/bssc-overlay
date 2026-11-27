<script lang="ts" module>
	export const syncOptions = [
		{ value: "slow", label: "Gradual time adjustment" },
		{ value: "wait-for-all", label: "Wait for every player, black until all found" },
	] as const;

	export const saberOptions = [
		{ value: "default", label: "Default" },
		{ value: "beatkhana", label: "BeatKhana" },
		{ value: "cg5", label: "CG5" },
		{ value: "cube-community-new", label: "Cube Community, this is incomplete" },
		{ value: "cube-community-v1", label: "Cube Community V1, this is incomplete" },
		{ value: "euc", label: "European Championship" },
		{ value: "spider-slider-sticks", label: "Spider Slider Sticks" },
	] as const;

	export const lightOptions = [
		{ value: "full", label: "Full lighting" },
		{ value: "static", label: "Static lighting" },
		{ value: "none", label: "Lighting off" },
	] as const;

	export const trailOptions = [
		{ value: "flag", label: "Flag" },
		{ value: "rectangle", label: "Rectangle" },
	] as const;

	export type ReplaySyncKind = (typeof syncOptions)[number]["value"];
	export type ReplaySaberModel = (typeof saberOptions)[number]["value"];
	export type ReplayLightMode = (typeof lightOptions)[number]["value"];
	export type ReplayTrailStyle = (typeof trailOptions)[number]["value"];
	export type ReplayPlayerStatus = "connecting" | "waiting" | "loading" | "buffering" | "watching" | "paused" | "reconnecting" | "error";

	export interface ReplayPosition {
		x: number;
		y: number;
		width: number;
		height: number;
	}

	export interface ReplaySaberSettings {
		showSabers?: boolean;
		showSaberTrails?: boolean;
		replayTrailStyle?: ReplayTrailStyle;
		replayTrailLength?: number;
		replayTrailThinness?: number;
		replayTrailSamples?: number;
		replayTrailFade?: number;
		replayTrailOpacity?: number;
		replayTrailMotionThreshold?: number;
		replayTrailSmoothing?: boolean;
		saberScale?: number;
		saberWidth?: number;
		saberBladeLength?: number;
		saberBladeWidth?: number;
		saberTipWidth?: number;
		saberHiltLength?: number;
		saberHiltWidth?: number;
		saberBladeThickness?: number;
		saberCoreThickness?: number;
		saberCoreInset?: number;
		saberTrailDuration?: number;
		saberTrailWidth?: number;
		saberTrailBrightness?: number;
		saberGripLength?: number;
		saberGripThickness?: number;
		saberGuardSize?: number;
		saberGuardThickness?: number;
		saberCollarSize?: number;
		saberCollarThickness?: number;
		saberCollarSpacing?: number;
		saberRingCount?: number;
		saberRingSize?: number;
		saberRingThickness?: number;
		saberRingSpacing?: number;
		saberPommelLength?: number;
		saberPommelThickness?: number;
		saberXOffset?: number;
		saberYOffset?: number;
		saberZOffset?: number;
		saberXRotation?: number;
		saberYRotation?: number;
		saberZRotation?: number;
	}

	export interface ReplayViewerSettings extends ReplaySaberSettings {
		qualityPreset?: "broadcast";
		graphicsQuality?: "none" | "low" | "medium" | "high";
		renderScale?: number;
		outputWidth?: number;
		outputHeight?: number;
		maxFps?: number;
		msaaSamples?: number;
		mirrorQuality?: "none" | "low" | "medium" | "high";
		mirrorResolution?: number;
		mirrorMsaaSamples?: number;
		postBloomWidth?: number;
		bloomFogSize?: number;
		screenDisplacement?: boolean;
		screenDisplacementEffects?: boolean;
		preferReplayColors?: boolean;
		customColors?: boolean;
		leftColor?: string;
		rightColor?: string;
		obstacleColor?: string;
		preferReplayEnvironment?: boolean;
		preferReplayEnvironmentColors?: boolean;
		customEnvironmentColors?: boolean;
		useMapEnvironment?: boolean;
		environmentLeftColor?: string;
		environmentRightColor?: string;
		environmentWhiteColor?: string;
		environmentLeftBoostColor?: string;
		environmentRightBoostColor?: string;
		environmentWhiteBoostColor?: string;
		syncThresholdMs?: number;
		syncIntervalMs?: number;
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

	export interface ReplayPlayerState extends ReplayPlayerScore {
		status: ReplayPlayerStatus;
	}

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
	let signature = "";
	let layoutSignature = "";
	let configTimer: ReturnType<typeof setTimeout> | undefined;

	function finite(value: number | undefined, fallback: number) {
		return value !== undefined && Number.isFinite(value) ? value : fallback;
	}

	function clamp(value: number | undefined, fallback: number, min: number, max: number) {
		return Math.max(min, Math.min(max, finite(value, fallback)));
	}

	const configs = $derived.by(() => {
		if (players.length > 12) throw new RangeError("ChroViewer supports at most 12 players.");
		const ids = new Set<string>();
		return players.map((player) => {
			const playerId = player.playerId.trim();
			if (!/^\d+$/.test(playerId)) throw new TypeError("Replay playerId must be a numeric platform ID string.");
			const id = player.id ?? playerId;
			if (!id || ids.has(id)) throw new TypeError("Replay tile IDs must be nonempty and unique.");
			ids.add(id);
			return {
				id,
				playerId,
				platformIds: [...new Set([playerId, ...(player.platformIds ?? [])].map((value) => value.trim()).filter(Boolean))],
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
				},
				score: syncScores ? (player.score ?? null) : null,
			};
		});
	});
	const outputWidth = $derived(Math.max(1, finite(width, Math.max(1, ...configs.map((player) => player.x + player.width)))));
	const outputHeight = $derived(Math.max(1, finite(height, Math.max(1, ...configs.map((player) => player.y + player.height)))));
	const message = $derived({
		type: "beatkhana:multiview-config",
		version: 1,
		players: configs,
		scores: { rateHz: syncScores ? clamp(Math.round(scoreRateHz), 0, 0, 60) : 0 },
	});

	function send(force = false, flush = false) {
		if (!ready || !frame?.contentWindow) return;
		const nextSignature = JSON.stringify(message);
		if (!force && signature === nextSignature) return;
		const nextLayout = JSON.stringify([message.scores, configs.map(({ score, ...config }) => config)]);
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
		frame.contentWindow.postMessage(JSON.parse(nextSignature), viewerOrigin);
	}

	function isRecord(value: unknown): value is Record<string, unknown> {
		return value !== null && typeof value === "object" && !Array.isArray(value);
	}

	function isScore(value: unknown): value is ReplayScore {
		const keys = [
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
		return isRecord(value) && keys.every((key) => value[key] === undefined || (typeof value[key] === "number" && Number.isFinite(value[key])));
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
			["time", "beat", "duration"].every((key) => typeof value[key] === "number" && Number.isFinite(value[key])) &&
			typeof value.playing === "boolean" &&
			(value.mapHash === null || typeof value.mapHash === "string") &&
			(value.map === null || (isRecord(value.map) && [value.map.title, value.map.subtitle, value.map.author, value.map.mapper].every((entry) => typeof entry === "string"))) &&
			Array.isArray(value.players) &&
			value.players.every(
				(player: unknown) =>
					isPlayerScore(player) &&
					"status" in player &&
					typeof player.status === "string" &&
					["connecting", "waiting", "loading", "buffering", "watching", "paused", "reconnecting", "error"].includes(player.status),
			)
		);
	}

	function receive(event: MessageEvent<unknown>) {
		if (event.origin !== viewerOrigin || event.source !== frame?.contentWindow || !isRecord(event.data) || event.data.version !== 1) return;
		const data = event.data;
		if (data.type === "beatkhana:multiview-ready") {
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
		message;
		ready;
		untrack(() => send());
	});
</script>

<div class="replay-compositor" style:width={`${outputWidth}px`} style:height={`${outputHeight}px`} style:background={backgroundColor}>
	<iframe bind:this={frame} title="Synchronized replay compositor" {src} onload={() => send(true)} allow="autoplay; fullscreen"></iframe>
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
