import { contextBridge, ipcRenderer } from 'electron';
import type {
  AuthStatus,
  BrainConfigInfo,
  BrainSavePayload,
  BrainTestResult,
  ConnectedDevice,
  CursorPayload,
  DiagnosticFixId,
  DiagnosticsReportInfo,
  DisplaySourceInfo,
  FrameMeta,
  InkPayload,
  LogEntry,
  NaviSkillInfo,
  OverlayAnnotation,
  OverlayState,
  PhoneHubStatus,
  SessionState,
  SignalingAnswer,
  SignalingOfferRequest,
  TinyAsrStatusInfo,
  TunnelStatusInfo,
  VoiceprintProfileInfo,
  VoiceSettingsInfo,
} from './types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const naviApi = {
  // Auth
  getAuthStatus: (): Promise<AuthStatus> => ipcRenderer.invoke('auth:status'),
  signIn: (switchAccount = false): Promise<AuthStatus> => ipcRenderer.invoke('auth:signIn', switchAccount),
  cancelSignIn: (): Promise<void> => ipcRenderer.invoke('auth:cancel'),
  signOut: (): Promise<AuthStatus> => ipcRenderer.invoke('auth:signOut'),

  // Sources & control toggle
  listSources: (): Promise<DisplaySourceInfo[]> => ipcRenderer.invoke('desktop:listSources'),
  setControlEnabled: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('desktop:setControl', enabled),
  getControlEnabled: (): Promise<boolean> => ipcRenderer.invoke('desktop:getControl'),

  // Phone Companion Hub
  getHubStatus: (): Promise<PhoneHubStatus> => ipcRenderer.invoke('hub:status'),
  startHub: (): Promise<PhoneHubStatus> => ipcRenderer.invoke('hub:start'),
  stopHub: (): Promise<PhoneHubStatus> => ipcRenderer.invoke('hub:stop'),
  rotateHubPairing: (): Promise<PhoneHubStatus> => ipcRenderer.invoke('hub:rotate'),
  getTunnelStatus: (): Promise<TunnelStatusInfo> => ipcRenderer.invoke('tunnel:status'),
  startTunnel: (): Promise<TunnelStatusInfo> => ipcRenderer.invoke('tunnel:start'),
  stopTunnel: (): Promise<TunnelStatusInfo> => ipcRenderer.invoke('tunnel:stop'),
  pushPreview: (dataUrl: string): void => ipcRenderer.send('hub:preview', dataUrl),

  // Navi Brain (AI provider config & test)
  getBrain: (): Promise<BrainConfigInfo> => ipcRenderer.invoke('brain:get'),
  saveBrain: (payload: BrainSavePayload): Promise<BrainConfigInfo> => ipcRenderer.invoke('brain:save', payload),
  testBrain: (): Promise<BrainTestResult> => ipcRenderer.invoke('brain:test'),
  clearBrainMemory: (): Promise<void> => ipcRenderer.invoke('brain:clearMemory'),

  // Train Navi (custom tasks)
  listSkills: (): Promise<NaviSkillInfo[]> => ipcRenderer.invoke('skills:list'),
  saveSkill: (payload: { trigger: string; steps: string[]; description?: string }): Promise<NaviSkillInfo> =>
    ipcRenderer.invoke('skills:save', payload),
  deleteSkill: (id: string): Promise<boolean> => ipcRenderer.invoke('skills:delete', id),
  runSkill: (trigger: string): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('skills:run', trigger),

  // Follow-up command & Local (no sign-in) mode
  getMode: (): Promise<'local' | 'skydive'> => ipcRenderer.invoke('mode:get'),
  setMode: (mode: 'local' | 'skydive'): Promise<'local' | 'skydive'> => ipcRenderer.invoke('mode:set', mode),
  startLocal: (req: { sourceId: string; task?: string; muted?: boolean }): Promise<void> =>
    ipcRenderer.invoke('local:start', req),
  startVoice: (): Promise<boolean> => ipcRenderer.invoke('voice:start'),
  stopVoice: (): Promise<void> => ipcRenderer.invoke('voice:stop'),
  setSpeakEnabled: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('voice:setSpeak', enabled),
  getVoiceSettings: (): Promise<VoiceSettingsInfo> => ipcRenderer.invoke('voice:getSettings'),
  setVoiceSettings: (patch: Partial<VoiceSettingsInfo>): Promise<VoiceSettingsInfo> =>
    ipcRenderer.invoke('voice:setSettings', patch),
  getVoiceprint: (): Promise<VoiceprintProfileInfo | null> => ipcRenderer.invoke('voiceprint:get'),
  saveVoiceprint: (profile: VoiceprintProfileInfo): Promise<VoiceprintProfileInfo> =>
    ipcRenderer.invoke('voiceprint:save', profile),
  clearVoiceprint: (): Promise<void> => ipcRenderer.invoke('voiceprint:clear'),
  getTinyAsrStatus: (): Promise<TinyAsrStatusInfo> => ipcRenderer.invoke('tinyasr:status'),
  readTinyAsrAsset: (relPath: string): Promise<ArrayBuffer> => ipcRenderer.invoke('tinyasr:readAsset', relPath),
  submitVoiceTranscript: (text: string, meta?: { engine?: string; lang?: string; wake?: boolean }): Promise<{ ok: boolean; message?: string }> =>
    ipcRenderer.invoke('voice:transcript', text, meta),
  notifyVoiceWake: (awake: boolean, seconds?: number): void => ipcRenderer.send('voice:wake', awake, seconds),
  notifyVoiceHearing: (partial: string): void => ipcRenderer.send('voice:hearing', partial),
  sendFollowUp: (text: string): Promise<{ ok: boolean; message?: string }> => ipcRenderer.invoke('command:send', text),

  // Signaling & protocol bridge
  sendOffer: (req: SignalingOfferRequest): Promise<SignalingAnswer> => ipcRenderer.invoke('signaling:offer', req),
  startProtocol: (req: { sessionId: string; task: string; ink: boolean; sourceId: string }): Promise<void> =>
    ipcRenderer.invoke('protocol:start', req),
  sendFrameMeta: (meta: FrameMeta): void => ipcRenderer.send('protocol:frame', meta),
  sendDataChannelMessage: (raw: string): void => ipcRenderer.send('protocol:event', raw),
  interruptProtocol: (): void => ipcRenderer.send('protocol:interrupt'),
  stopProtocol: (reason?: string): Promise<void> => ipcRenderer.invoke('protocol:stop', reason),
  setSessionState: (state: SessionState): void => ipcRenderer.send('session:state', state),
  setMuted: (muted: boolean): void => ipcRenderer.send('session:muted', muted),
  log: (level: LogEntry['level'], title: string, detail?: string): void =>
    ipcRenderer.send('log:push', { level, title, detail }),
  listLogs: (): Promise<LogEntry[]> => ipcRenderer.invoke('logs:list'),
  clearLogs: (): Promise<void> => ipcRenderer.invoke('logs:clear'),
  analyzeLogs: (): Promise<DiagnosticsReportInfo> => ipcRenderer.invoke('diag:analyze'),
  runDiagnosticFix: (fixId: DiagnosticFixId): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('diag:fix', fixId),
  exportDiagnostics: (): Promise<{ ok: boolean; text: string }> => ipcRenderer.invoke('diag:export'),

  // Overlay actions
  overlayStop: (): void => ipcRenderer.send('overlay:stop'),
  overlayToggleMute: (): void => ipcRenderer.send('overlay:toggleMute'),
  overlayShowMain: (): void => ipcRenderer.send('overlay:showMain'),
  clearAnnotations: (): void => ipcRenderer.send('overlay:clearAnnotations'),

  // Events
  onLog: (cb: (entry: LogEntry) => void) => subscribe<LogEntry>('event:log', cb),
  onProtocolSend: (cb: (raw: string) => void) => subscribe<string>('protocol:send', cb),
  onProtocolReady: (cb: () => void) => subscribe<void>('protocol:ready', cb),
  onProtocolEnd: (cb: (info: { isError: boolean; isAccessDenied: boolean; isUsageLimit: boolean; message?: string }) => void) =>
    subscribe('protocol:end', cb),
  onControlChanged: (cb: (enabled: boolean) => void) => subscribe<boolean>('event:control', cb),
  onEmergencyStop: (cb: () => void) => subscribe<void>('event:emergencyStop', cb),
  onRemoteStart: (cb: (task: string) => void) => subscribe<string>('event:remoteStart', cb),
  onSetMuted: (cb: (muted: boolean) => void) => subscribe<boolean>('event:setMuted', cb),
  onSpeakChanged: (cb: (enabled: boolean) => void) => subscribe<boolean>('event:speakChanged', cb),
  onSpeakActive: (cb: (speaking: boolean) => void) => subscribe<boolean>('event:speakActive', cb),
  onVoiceStatus: (cb: (info: { status: 'idle' | 'listening' | 'error'; detail?: string }) => void) =>
    subscribe('event:voiceStatus', cb),
  onDevicesChanged: (cb: (devices: ConnectedDevice[]) => void) => subscribe<ConnectedDevice[]>('event:devices', cb),
  onTunnelChanged: (cb: (info: TunnelStatusInfo) => void) => subscribe<TunnelStatusInfo>('event:tunnel', cb),
  onSkillsChanged: (cb: (skills: NaviSkillInfo[]) => void) => subscribe<NaviSkillInfo[]>('event:skills', cb),
  onOverlayState: (cb: (state: OverlayState) => void) => subscribe<OverlayState>('overlay:state', cb),
  onOverlayInk: (cb: (payload: { ink: InkPayload; frameWidth: number; frameHeight: number }) => void) =>
    subscribe('overlay:ink', cb),
  onOverlayAnnotation: (cb: (annotation: OverlayAnnotation) => void) => subscribe<OverlayAnnotation>('overlay:annotation', cb),
  onOverlayCursor: (cb: (payload: CursorPayload) => void) => subscribe<CursorPayload>('overlay:cursor', cb),
  onOverlayToggleMute: (cb: () => void) => subscribe<void>('event:toggleMute', cb),
};

contextBridge.exposeInMainWorld('dots', naviApi);

export type NaviApi = typeof naviApi;
