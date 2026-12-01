export type SceneId = 'waiting' | 'picksbans' | 'preview' | 'gameplay' | 'mapend' | 'matchend' | 'casters';

export type CornerPosition =
	| 'top-left'
	| 'top-center'
	| 'top-right'
	| 'bottom-left'
	| 'bottom-center'
	| 'bottom-right';

export interface CornerSceneLayout {
	position: CornerPosition;
	offsetX: number;
	offsetY: number;
}

export type TransitionStyle = 'stinger' | 'shutter' | 'cut';

export type PlayerSlot = 'p1' | 'p2';

export type DraftStatus = 'available' | 'picked' | 'banned' | 'tiebreaker';

export type DraftActionType = 'protect' | 'ban' | 'pick' | 'tiebreaker';

export interface DraftFlowStep {
	action: DraftActionType;
	actor: PlayerSlot | null; // null for 'tiebreaker'
}

export interface DraftFlowPreset {
	id: string;
	name: string;
	bestOf: number;
	recommendedMaps: number;
	description: string;
	steps: DraftFlowStep[];
}

export interface DraftHistoryEntry {
	stepIndex: number;
	mapId: string;
	action: DraftActionType;
	actor: PlayerSlot | null;
	prevStatus: DraftStatus;
	prevActionedBy: PlayerSlot | null;
	prevPickOrder: number | null;
	prevProtectedBy: PlayerSlot | null;
	autoAssigned?: boolean;
}

export interface DraftFlowState {
	presetId: string;
	flowName: string;
	steps: DraftFlowStep[];
	currentStepIndex: number;
	flipped: boolean;
	autoTiebreaker: boolean;
	history: DraftHistoryEntry[];
	/** BeatKhana! match GUID currently synced with this flow */
	bkMatchGuid?: string | null;
	/** BeatKhana! flow signature (`${guid}:${parts.join(',')}`) so repeated updates don't clobber manual edits */
	bkFlowSignature?: string | null;
	/** Count of BeatKhana! map-draft actions (`mapPick`, `mapBan`, `tiebreaker`) recorded on the match */
	bkMapActionCount?: number;
	/** Last BeatKhana! `side1TeamGuid` seen on this match for triggering the Team 1 side-selection animation */
	bkSide1TeamGuid?: string | null;
	/** Count of BeatKhana! `decideTeams` flow entries seen on this match */
	bkDecideTeamsCount?: number;
	/** Signature of the latest BeatKhana! replay call so animations fire once per call */
	bkReplaySignature?: string | null;
	/** Active BeatKhana! timeout GUID currently mirrored into overlay state */
	bkTimeoutGuid?: string | null;
	/** Operator skipped remaining manual protects so the flow can jump to BeatKhana's current step */
	manualProtectsDone?: boolean;
	/** True after a map is picked; hides the next-step indicator on the overlay until "Map Played" is pressed */
	awaitingMapPlay?: boolean;
}

export interface SideSelectEvent {
	seq: number;
	winnerSlot: PlayerSlot;
	p1Name: string;
	p1Avatar: string;
	p2Name: string;
	p2Avatar: string;
	roundName?: string;
	p1Roll?: number | null;
	p2Roll?: number | null;
	rollWinnerSlot?: PlayerSlot | null;
	rollWinnerName?: string | null;
	rollWinnerChose?: 'team1' | 'team2' | null;
}

export interface ReplayCallEvent {
	seq: number;
	callerSlot: PlayerSlot;
	callerName: string;
	callerAvatar: string;
	opponentName: string;
	opponentAvatar: string;
	replaysRemaining: number;
	replaysMax: number;
	mapName?: string;
	mapCoverUrl?: string;
	toBeatAccuracy?: number;
	toBeatScore?: number;
	roundName?: string;
}

export interface BreakTimeoutState {
	active: boolean;
	guid: string | null;
	kind: 'team' | 'technical';
	callerSlot: PlayerSlot | null;
	callerName: string;
	callerAvatar: string;
	durationSeconds: number;
	startedAtMs: number | null;
	endsAtMs: number | null;
	source: 'beatkhana' | 'manual';
	calledByName?: string | null;
}

export interface PlayerInfo {
	id: string;
	scoresaberId: string;
	/** All known numeric platform IDs (Steam / Oculus / Quest / ScoreSaber / BeatLeader) for ReplayCompositor */
	platformIds?: string[];
	/** Discord user IDs / handles extracted from BeatKhana for matching Dyno rolls */
	discordIds?: string[];
	discordNames?: string[];
	source?: 'scoresaber' | 'beatleader';
	name: string;
	avatarUrl: string;
	country: string;
	globalRank: number;
	countryRank: number;
	pp: number;
	seed: number;
	score: number;
	replaysRemaining: number;
	replaysMax: number;
}

export interface PoolMap {
	id: string;
	hash: string;
	key: string;
	songName: string;
	songSubName: string;
	songAuthorName: string;
	levelAuthorName: string;
	coverUrl: string;
	characteristic: string;
	difficulty: 'Easy' | 'Normal' | 'Hard' | 'Expert' | 'ExpertPlus';
	modifiers: string[];
	bpm: number;
	duration: number;
	njs: number;
	nps: number;
	notes: number;
	stars: number | null;
	// Picks / Bans / Protects state
	status: DraftStatus;
	actionedBy: PlayerSlot | null;
	pickOrder: number | null;
	protectedBy: PlayerSlot | null;
	winner: PlayerSlot | null;
	// Optional explicit local .mp4 filename inside static/previews/
	previewFile: string | null;
}

export interface MapPlayerResult {
	accuracy: number;
	score: number;
	misses: number;
	badCuts: number;
	fullCombo: boolean;
}

export interface PlayedMapResult {
	mapId: string;
	mapName: string;
	songAuthorName: string;
	levelAuthorName: string;
	difficulty: PoolMap['difficulty'];
	modifiers?: string[];
	coverUrl: string;
	key: string;
	pickedBy: PlayerSlot | 'tb' | null;
	p1: MapPlayerResult;
	p2: MapPlayerResult;
	winner: PlayerSlot | 'draw' | null;
}

export interface CountdownState {
	/** Remaining seconds when paused, or base seconds when startedAtMs is set */
	remainingSeconds: number;
	running: boolean;
	/** Epoch ms when timer was last started/synced */
	startedAtMs: number | null;
	/** Optional target epoch ms to count down toward (e.g. match start time) */
	targetTimeMs?: number | null;
	/** Scheduled match start epoch ms synced from BeatKhana (when available) */
	scheduledMatchTimeMs?: number | null;
	label: string;
}

export interface PreviewState {
	/** Map ID being previewed, or null */
	mapId: string | null;
	/** Explicit .mp4 filename in /previews/<file> (overrides mapId auto-match when set) */
	manualFile: string | null;
	/** Force pure black screen even if a file matches */
	forceBlack: boolean;
	playing: boolean;
	muted: boolean;
	loop: boolean;
	volume: number;
	showHud: boolean;
	/** Seconds of playback before video blurs into Map (left) + PvP (right) showcase */
	blurAfterSeconds: number;
	/** Manual operator override to immediately show the blurred split showcase */
	forceShowcase: boolean;
	/** Incremented to trigger a clean restart from 0s on all overlay clients */
	restartToken: number;
}

export interface LivePlayerTelemetry {
	accuracy: number;
	score: number;
	combo: number;
	notesMissed: number;
	badCuts: number;
	wallHits: number;
	bombHits: number;
	/** Optional extended TA fields forwarded to ChroViewer ReplayCompositor for frame-synced scores */
	songPosition?: number;
	scoreWithModifiers?: number;
	maxScore?: number;
	maxScoreWithModifiers?: number;
	maxCombo?: number;
	playerHealth?: number;
}

export interface BeatKhanaRuntimeConfig {
	enabled: boolean;
	wsUrl: string;
	apiUrl: string;
	tournamentSlug: string;
	tournamentGuid: string;
	overlayGuid: string;
	/** Optional direct BeatKhana! Match GUID (uses match:subscribe if Overlay GUID is empty) */
	matchGuid: string;
	/** BeatKhana! OAuth 2.0 Application Client ID (from beatkhana.com/developers) */
	oauthClientId: string;
	/** Optional BeatKhana! OAuth 2.0 Client Secret (leave empty for PKCE public apps) */
	oauthClientSecret: string;
	oauthScopes: string;
	taHost: string;
	taPort: string;
	/** BeatKhana! API Key (bk_...) or OAuth 2.0 Bearer access_token */
	authToken: string;
	refreshToken: string;
	/** Non-secret metadata flags for UI/sync state */
	hasAuthToken?: boolean;
	hasRefreshToken?: boolean;
	hasClientSecret?: boolean;
	/** Preserves manual P1 <-> P2 swap across live BeatKhana updates */
	swapSides?: boolean;
}

export interface ReplayCompositorConfig {
	enabled: boolean;
	syncKind: 'slow' | 'wait-for-all';
	waitSeconds: number;
	saber:
		| 'default'
		| 'beatkhana'
		| 'cg5'
		| 'cube-community-new'
		| 'cube-community-v1'
		| 'euc'
		| 'spider-slider-sticks';
	lights: 'full' | 'static' | 'none';
	masterVolume: number;
	hitsoundVolume: number;
	disableGameUI: boolean;
	hidePlatform: boolean;
}

export interface GameplayStreamState {
	/** Synchronized ChroViewer ReplayCompositor settings */
	replay: ReplayCompositorConfig;
	/** Replay "Score to Beat" metadata from BeatKhana */
	isReplay: boolean;
	replaySide: 'left' | 'right' | null;
	toBeatAccuracy: number;
	toBeatScore: number;
	/** Optional preview simulation toggle for testing live gameplay HUD */
	simulateLive: boolean;
	p1Telemetry: LivePlayerTelemetry;
	p2Telemetry: LivePlayerTelemetry;
}

export interface OverlayState {
	version: number;
	tournamentName: string;
	tournamentShort: string;
	roundName: string;
	bestOf: number;
	scene: SceneId;
	transition: TransitionStyle;
	/** Incremented whenever a scene change is triggered */
	sceneSeq: number;
	/** Last map action timestamp & metadata for highlight animations */
	lastDraftEvent: {
		seq: number;
		mapId: string;
		kind: 'pick' | 'ban' | 'protect' | 'tb' | 'clear';
		by: PlayerSlot | null;
	} | null;
	/** Last BeatKhana! Team 1 side selection reveal event */
	lastSideSelectEvent: SideSelectEvent | null;
	/** Last Replay Call broadcast animation event */
	lastReplayCallEvent: ReplayCallEvent | null;
	/** Active 5-minute break / timeout state (synced with BeatKhana! or local operator) */
	breakTimeout: BreakTimeoutState;
	p1: PlayerInfo;
	p2: PlayerInfo;
	poolName: string;
	poolAuthor: string;
	draftFlow: DraftFlowState;
	maps: PoolMap[];
	activeMapId: string | null;
	waiting: {
		headline: string;
		ticker: string;
		countdown: CountdownState;
	};
	preview: PreviewState;
	mapEnd: {
		currentResult: PlayedMapResult;
		history: PlayedMapResult[];
		revealSeq: number;
	};
	beatkhana: BeatKhanaRuntimeConfig;
	gameplay: GameplayStreamState;
	casters: CastersOverlaySettings;
	spotify: SpotifyOverlaySettings;
}

export interface CastersOverlaySettings {
	headline: string;
	subtitle: string;
	cornerEnabled: boolean;
	cornerPosition: CornerPosition;
	cornerLayouts: Partial<Record<SceneId, CornerSceneLayout>>;
	cornerScenes: SceneId[];
	slot1UserId: string | null;
	slot2UserId: string | null;
	excludedUserIds: string[];
}

export interface DiscordCasterMember {
	id: string;
	username: string;
	displayName: string;
	avatarUrl: string;
	selfMute: boolean;
	selfDeaf: boolean;
	serverMute: boolean;
	serverDeaf: boolean;
	speaking: boolean;
	inChannel?: boolean;
}

export interface DiscordCastersLive {
	configured: boolean;
	enabled: boolean;
	joinVoice: boolean;
	status: 'disabled' | 'connecting' | 'ready' | 'voice_connected' | 'error';
	error: string | null;
	botTag: string | null;
	guildId: string | null;
	guildName: string | null;
	channelId: string | null;
	channelName: string | null;
	members: DiscordCasterMember[];
	updatedAtMs: number;
}

export interface PreviewFileInfo {
	filename: string;
	url: string;
	sizeBytes: number;
}

export interface SpotifyOverlaySettings {
	cornerEnabled: boolean;
	cornerPosition: CornerPosition;
	cornerLayouts: Partial<Record<SceneId, CornerSceneLayout>>;
	cornerScenes: SceneId[];
	hideWhenPaused: boolean;
	showAlbumArt: boolean;
	previewSample: boolean;
	autoPauseOnInactiveScene: boolean;
	autoResumeOnActiveScene: boolean;
}

export interface SpotifyTrackInfo {
	id: string;
	title: string;
	artists: string;
	album: string;
	albumArtUrl: string;
	durationMs: number;
	progressMs: number;
	isPlaying: boolean;
	url: string;
}

export interface SpotifyNowPlayingLive {
	configured: boolean;
	connected: boolean;
	enabled: boolean;
	status: 'disabled' | 'unauthenticated' | 'idle' | 'playing' | 'paused' | 'error';
	error: string | null;
	accountName: string | null;
	autoPaused?: boolean;
	track: SpotifyTrackInfo | null;
	fetchedAtMs: number;
	updatedAtMs: number;
	clientReceivedAtMs?: number;
}

export interface DiscordRollEntry {
	messageId: string;
	userId: string;
	username: string;
	displayName: string;
	value: number;
	timestampMs: number;
	assignedSlot: PlayerSlot | null;
	assignedPlayerName?: string | null;
}

export interface DiscordRollsLive {
	enabled: boolean;
	configured: boolean;
	status: 'disabled' | 'watching' | 'error';
	error: string | null;
	channelId: string | null;
	p1Roll: DiscordRollEntry | null;
	p2Roll: DiscordRollEntry | null;
	unmatched: DiscordRollEntry[];
	missingContentIntent?: boolean;
	updatedAtMs: number;
}
