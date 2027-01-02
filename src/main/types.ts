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

export interface StartSessionRequest {
  sourceId: string;
  task: string;
  voice: boolean;
  muted: boolean;
  ink: boolean;
  maxMinutes: number;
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

export interface ProtocolCommandEvent {
  method: string;
  params: Record<string, unknown>;
  executed: boolean;
  reason?: string;
}

export interface NaviSkillInfo {
  id: string;
  trigger: string;
  steps: string[];
  description?: string;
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

export type RemoteAction =
  | 'start'
  | 'stop'
  | 'mute'
  | 'unmute'
  | 'speak_mute'
  | 'speak_unmute'
  | 'control_on'
  | 'control_off'
  | 'refresh_preview';

export interface RemoteCommandPayload {
  source: 'phone' | 'desktop';
  text?: string;
  action?: RemoteAction;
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

export type OverlayAnnotation =
  | { kind: 'clear' }
  | { kind: 'circle'; x: number; y: number; r: number; label?: string; color?: string; normalized?: boolean }
  | { kind: 'highlight'; x: number; y: number; w: number; h: number; label?: string; color?: string; normalized?: boolean }
  | { kind: 'arrow'; x1: number; y1: number; x2: number; y2: number; label?: string; color?: string; normalized?: boolean };

export interface TunnelStatusInfo {
  running: boolean;
  url: string | null;
  pairUrl: string | null;
  qrDataUrl: string | null;
  error: string | null;
  installed: boolean;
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

