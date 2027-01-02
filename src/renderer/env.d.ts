export type SessionState =
  | 'idle'
  | 'signing_in'
  | 'connecting'
  | 'active'
  | 'stopping'
  | 'error';

export type LogLevel = 'info' | 'warn' | 'error' | 'cmd' | 'blocked';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  title: string;
  detail?: string;
}

export interface AuthStatus {
  signedIn: boolean;
  accountId: string | null;
  expiresAt: number | null;
}

export interface DisplaySourceInfo {
  id: string;
  name: string;
  thumbnailDataUrl: string;
  width: number;
  height: number;
  displayId?: string;
}

export interface FrameMeta {
  frame_id: number;
  width: number;
  height: number;
  input_window: number;
  input_video_capture_ntp_ms: number;
}

export interface InkPayload {
  clear?: boolean;
  xy?: number[];
  color?: string;
  size?: number;
  text?: string;
}

export type OverlayAnnotation =
  | { kind: 'clear' }
  | { kind: 'circle'; x: number; y: number; r: number; label?: string; color?: string; normalized?: boolean }
  | { kind: 'highlight'; x: number; y: number; w: number; h: number; label?: string; color?: string; normalized?: boolean }
  | { kind: 'arrow'; x1: number; y1: number; x2: number; y2: number; label?: string; color?: string; normalized?: boolean };

export interface CursorPayload {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayTheme {
  accent?: string;
  mode?: 'dark' | 'light';
}

export interface OverlayState {
  visible: boolean;
  sessionState: SessionState;
  muted: boolean;
  speakEnabled?: boolean;
  controlEnabled: boolean;
  label: string;
  labelTs: number;
  theme?: OverlayTheme;
}

export interface SignalingOfferRequest {
  sdp: string;
  ink: boolean;
  forceRefresh?: boolean;
}

export interface SignalingAnswer {
  sessionId: string;
  sdp: string;
}

export interface ConnectedDevice {
  id: string;
  name: string;
  connectedAt: number;
}

export interface PhoneHubStatus {
  running: boolean;
  port: number;
  url: string | null;
  allUrls: string[];
  pairUrl: string | null;
  pin: string | null;
  qrDataUrl: string | null;
  connectedPhones: number;
  devices: ConnectedDevice[];
  addresses: string[];
}

export interface TunnelStatusInfo {
  running: boolean;
  url: string | null;
  pairUrl: string | null;
  qrDataUrl: string | null;
  error: string | null;
  installed: boolean;
}

export type BrainProvider = 'nvidia' | 'omniroute' | 'ollama' | 'gemini' | 'groq' | 'openrouter' | 'openai' | 'custom';

export type VoiceEngineMode = 'tinyasr' | 'windows';
export type TinyAsrLang = 'hi' | 'en-US' | 'hi-Deva' | 'mr' | 'ur' | 'auto';

export interface VoiceSettingsInfo {
  engine: VoiceEngineMode;
  lang: TinyAsrLang;
}

export interface VoiceprintProfileInfo {
  enabled: boolean;
  ownerName: string;
  threshold: number;
  embedding: number[];
  samples: number;
  enrolledAt: number;
}

export interface TinyAsrStatusInfo {
  available: boolean;
  dir: string;
  wasmFiles: string[];
  models: string[];
  hasVad: boolean;
  hasLid: boolean;
}

export interface BrainConfigInfo {
  enabled: boolean;
  provider: BrainProvider;
  baseUrl: string;
  model: string;
  visionEnabled: boolean;
  hasApiKey: boolean;
}

export interface BrainSavePayload {
  enabled: boolean;
  provider: BrainProvider;
  baseUrl: string;
  model: string;
  visionEnabled?: boolean;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface BrainTestResult {
  ok: boolean;
  message: string;
  model?: string;
  latencyMs?: number;
}

export interface NaviSkillInfo {
  id: string;
  trigger: string;
  steps: string[];
  description?: string;
}

export type DiagnosticStatus = 'ok' | 'warn' | 'error';
export type DiagnosticFixId = 'seed_skills' | 'clear_memory' | 'start_hub' | 'use_ollama' | 'clear_logs';

export interface DiagnosticCheckInfo {
  id: string;
  label: string;
  status: DiagnosticStatus;
  summary: string;
  latencyMs?: number;
  fixId?: DiagnosticFixId;
  fixLabel?: string;
}

export interface LogFindingInfo {
  code: string;
  severity: DiagnosticStatus;
  count: number;
  title: string;
  suggestion: string;
  fixId?: DiagnosticFixId;
  fixLabel?: string;
}

export interface DiagnosticsReportInfo {
  checkedAt: number;
  overall: DiagnosticStatus;
  totalLogs: number;
  errorCount: number;
  warnCount: number;
  cmdCount: number;
  checks: DiagnosticCheckInfo[];
  findings: LogFindingInfo[];
}

export interface NaviApi {
  getAuthStatus: () => Promise<AuthStatus>;
  signIn: (switchAccount?: boolean) => Promise<AuthStatus>;
  cancelSignIn: () => Promise<void>;
  signOut: () => Promise<AuthStatus>;
  listSources: () => Promise<DisplaySourceInfo[]>;
  setControlEnabled: (enabled: boolean) => Promise<boolean>;
  getControlEnabled: () => Promise<boolean>;
  getHubStatus: () => Promise<PhoneHubStatus>;
  startHub: () => Promise<PhoneHubStatus>;
  stopHub: () => Promise<PhoneHubStatus>;
  rotateHubPairing: () => Promise<PhoneHubStatus>;
  getTunnelStatus: () => Promise<TunnelStatusInfo>;
  startTunnel: () => Promise<TunnelStatusInfo>;
  stopTunnel: () => Promise<TunnelStatusInfo>;
  pushPreview: (dataUrl: string) => void;
  getBrain: () => Promise<BrainConfigInfo>;
  saveBrain: (payload: BrainSavePayload) => Promise<BrainConfigInfo>;
  testBrain: () => Promise<BrainTestResult>;
  clearBrainMemory: () => Promise<void>;
  listSkills: () => Promise<NaviSkillInfo[]>;
  saveSkill: (payload: { trigger: string; steps: string[]; description?: string }) => Promise<NaviSkillInfo>;
  deleteSkill: (id: string) => Promise<boolean>;
  runSkill: (trigger: string) => Promise<{ ok: boolean; message: string }>;
  getMode: () => Promise<'local' | 'skydive'>;
  setMode: (mode: 'local' | 'skydive') => Promise<'local' | 'skydive'>;
  startLocal: (req: { sourceId: string; task?: string; muted?: boolean }) => Promise<void>;
  startVoice: () => Promise<boolean>;
  stopVoice: () => Promise<void>;
  setSpeakEnabled: (enabled: boolean) => Promise<boolean>;
  getVoiceSettings: () => Promise<VoiceSettingsInfo>;
  setVoiceSettings: (patch: Partial<VoiceSettingsInfo>) => Promise<VoiceSettingsInfo>;
  getVoiceprint: () => Promise<VoiceprintProfileInfo | null>;
  saveVoiceprint: (profile: VoiceprintProfileInfo) => Promise<VoiceprintProfileInfo>;
  clearVoiceprint: () => Promise<void>;
  getTinyAsrStatus: () => Promise<TinyAsrStatusInfo>;
  readTinyAsrAsset: (relPath: string) => Promise<ArrayBuffer>;
  submitVoiceTranscript: (text: string, meta?: { engine?: string; lang?: string; wake?: boolean }) => Promise<{ ok: boolean; message?: string }>;
  notifyVoiceWake: (awake: boolean, seconds?: number) => void;
  notifyVoiceHearing: (partial: string) => void;
  sendFollowUp: (text: string) => Promise<{ ok: boolean; message?: string }>;
  sendOffer: (req: SignalingOfferRequest) => Promise<SignalingAnswer>;
  startProtocol: (req: { sessionId: string; task: string; ink: boolean; sourceId: string }) => Promise<void>;
  sendFrameMeta: (meta: FrameMeta) => void;
  sendDataChannelMessage: (raw: string) => void;
  interruptProtocol: () => void;
  stopProtocol: (reason?: string) => Promise<void>;
  setSessionState: (state: SessionState) => void;
  setMuted: (muted: boolean) => void;
  log: (level: LogEntry['level'], title: string, detail?: string) => void;
  listLogs: () => Promise<LogEntry[]>;
  clearLogs: () => Promise<void>;
  analyzeLogs: () => Promise<DiagnosticsReportInfo>;
  runDiagnosticFix: (fixId: DiagnosticFixId) => Promise<{ ok: boolean; message: string }>;
  exportDiagnostics: () => Promise<{ ok: boolean; text: string }>;
  overlayStop: () => void;
  overlayToggleMute: () => void;
  overlayShowMain: () => void;
  clearAnnotations: () => void;
  onLog: (cb: (entry: LogEntry) => void) => () => void;
  onProtocolSend: (cb: (raw: string) => void) => () => void;
  onProtocolReady: (cb: () => void) => () => void;
  onProtocolEnd: (
    cb: (info: { isError: boolean; isAccessDenied: boolean; isUsageLimit: boolean; message?: string }) => void,
  ) => () => void;
  onControlChanged: (cb: (enabled: boolean) => void) => () => void;
  onEmergencyStop: (cb: () => void) => () => void;
  onRemoteStart: (cb: (task: string) => void) => () => void;
  onSetMuted: (cb: (muted: boolean) => void) => () => void;
  onSpeakChanged: (cb: (enabled: boolean) => void) => () => void;
  onSpeakActive: (cb: (speaking: boolean) => void) => () => void;
  onVoiceStatus: (cb: (info: { status: 'idle' | 'listening' | 'error'; detail?: string }) => void) => () => void;
  onDevicesChanged: (cb: (devices: ConnectedDevice[]) => void) => () => void;
  onTunnelChanged: (cb: (info: TunnelStatusInfo) => void) => () => void;
  onSkillsChanged: (cb: (skills: NaviSkillInfo[]) => void) => () => void;
  onOverlayState: (cb: (state: OverlayState) => void) => () => void;
  onOverlayInk: (cb: (payload: { ink: InkPayload; frameWidth: number; frameHeight: number }) => void) => () => void;
  onOverlayAnnotation: (cb: (annotation: OverlayAnnotation) => void) => () => void;
  onOverlayCursor: (cb: (payload: CursorPayload) => void) => () => void;
  onOverlayToggleMute: (cb: () => void) => () => void;
}

declare global {
  interface Window {
    dots: NaviApi;
  }
}
