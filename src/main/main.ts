import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  safeStorage,
  screen,
  shell,
  type Display,
} from 'electron';
import { AuthManager } from './auth';
import { NaviBrain } from './brain';
import { DesktopAdapter } from './desktopAdapter';
import { analyzeLogEntries, formatReportText, probeHttpJson, type DiagnosticCheck, type DiagnosticFixId, type DiagnosticsReport } from './diagnostics';
import { LocalAssistant } from './localAssistant';
import { LogStore } from './logStore';
import { NaviHub } from './naviHub';
import { postSkydiveOffer, SignalingError } from './signaling';
import { SkillStore } from './skillStore';
import { TunnelManager, type TunnelStatus } from './tunnel';
import { WindowsVoiceEngine } from './voiceEngine';
import type {
  BrainSavePayload,
  CursorPayload,
  DisplaySourceInfo,
  FrameMeta,
  InkPayload,
  LogEntry,
  LogLevel,
  OverlayAnnotation,
  OverlayState,
  RemoteCommandPayload,
  SessionState,
  SignalingOfferRequest,
  TinyAsrLang,
  TinyAsrStatusInfo,
  TunnelStatusInfo,
  VoiceEngineMode,
  VoiceprintProfileInfo,
  VoiceSettingsInfo,
} from './types';

interface ProtocolHostInstance {
  start(opts: { sessionId: string; task: string; ink: boolean }): Promise<void>;
  onFrame(meta: FrameMeta): Promise<void>;
  onDataChannelMessage(rawJson: string): Promise<void>;
  append(text: string): Promise<void>;
  interrupt(): void;
  close(): void;
}

type ProtocolHostCtor = new (callbacks: {
  voice: boolean;
  ink: boolean;
  onSend: (raw: string) => void;
  onReady: () => void;
  onEnd: (info: { isError: boolean; isAccessDenied: boolean; isUsageLimit: boolean; message?: string }) => void;
  onDispatch: (method: string, params: Record<string, unknown>) => Promise<boolean>;
}) => ProtocolHostInstance;

const importEsm = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<{ SkydiveProtocolHost: ProtocolHostCtor }>;

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let protocolHost: ProtocolHostInstance | null = null;
let protocolHostCtorPromise: Promise<ProtocolHostCtor> | null = null;
let authManager: AuthManager;
let desktopAdapter: DesktopAdapter;
let skillStore: SkillStore;
let naviBrain: NaviBrain;
let logStore: LogStore;
let localAssistant: LocalAssistant;
let voiceEngine: WindowsVoiceEngine;
let naviHub: NaviHub;
const tunnelManager = new TunnelManager();
let assistantMode: 'local' | 'skydive' = 'local';

const TINYASR_ALLOWED_WASM = new Set(['tinyasr.wasm', 'tinyasr-relaxed.wasm']);
const TINYASR_ALLOWED_MODELS = new Set(['silero_vad.onnx', 'tinylid.bin', 'en.tzf', 'hi-mr-ur.tzf']);
const VALID_VOICE_LANGS = new Set<TinyAsrLang>(['hi', 'en-US', 'hi-Deva', 'mr', 'ur', 'auto']);

let voiceSettings: VoiceSettingsInfo = { engine: 'tinyasr', lang: 'hi' };

function getTinyAsrDir(): string {
  return path.join(app.getPath('userData'), 'tinyasr');
}

function getTinyAsrStatus(): TinyAsrStatusInfo {
  const dir = getTinyAsrDir();
  const wasmFiles = Array.from(TINYASR_ALLOWED_WASM).filter((f) => fs.existsSync(path.join(dir, 'wasm', f)));
  const models = Array.from(TINYASR_ALLOWED_MODELS).filter((f) => fs.existsSync(path.join(dir, 'models', f)));
  const hasVad = models.includes('silero_vad.onnx');
  const hasLid = models.includes('tinylid.bin');
  return {
    available: wasmFiles.length > 0 && hasVad && (models.includes('hi-mr-ur.tzf') || models.includes('en.tzf')),
    dir,
    wasmFiles,
    models,
    hasVad,
    hasLid,
  };
}

function loadVoiceSettings(): VoiceSettingsInfo {
  const st = getTinyAsrStatus();
  const fallback: VoiceSettingsInfo = { engine: st.available ? 'tinyasr' : 'windows', lang: 'hi' };
  const file = path.join(app.getPath('userData'), 'navi-voice.json');
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<VoiceSettingsInfo>;
    const engine: VoiceEngineMode =
      raw.engine === 'windows' ? 'windows' : st.available ? 'tinyasr' : 'windows';
    const lang: TinyAsrLang = raw.lang && VALID_VOICE_LANGS.has(raw.lang) ? raw.lang : 'hi';
    return { engine, lang };
  } catch {
    return fallback;
  }
}

function saveVoiceSettings(next: VoiceSettingsInfo): void {
  voiceSettings = next;
  const file = path.join(app.getPath('userData'), 'navi-voice.json');
  try {
    fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // ignore save error
  }
}

async function buildTunnelInfo(raw: TunnelStatus): Promise<TunnelStatusInfo> {
  if (!raw.url) {
    return { ...raw, pairUrl: null, qrDataUrl: null };
  }
  const { pairUrl, qrDataUrl } = await naviHub.makeExternalPairInfo(raw.url);
  return { ...raw, pairUrl, qrDataUrl };
}

function syncSkillsEverywhere(): void {
  const list = skillStore.list();
  voiceEngine?.setCustomPhrases(skillStore.triggers());
  naviHub?.broadcast({ type: 'skills', data: list });
  mainWindow?.webContents.send('event:skills', list);
}

async function captureScreenForVision(): Promise<string | null> {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1024, height: 576 },
    });
    const img = sources[0]?.thumbnail;
    if (!img) return null;
    const jpeg = img.toJPEG(72);
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch {
    return null;
  }
}

async function refreshDesktopPreview(): Promise<void> {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 640, height: 360 },
  });
  if (sources[0]) {
    latestPreviewDataUrl = sources[0].thumbnail.toDataURL();
    naviHub?.broadcast({ type: 'preview', dataUrl: latestPreviewDataUrl });
  }
}

let sessionState: SessionState = 'idle';
let micMuted = false;
let latestPreviewDataUrl: string | null = null;
let currentDisplay: Display | null = null;

let overlayState: OverlayState = {
  visible: false,
  sessionState: 'idle',
  muted: false,
  controlEnabled: false,
  label: '',
  labelTs: 0,
};

function emitLog(level: LogLevel, title: string, detail?: string): void {
  const entry: LogEntry = logStore
    ? logStore.append(level, title, detail)
    : { id: Date.now(), ts: Date.now(), level, title, detail };
  mainWindow?.webContents.send('event:log', entry);
  naviHub?.broadcast({ type: 'log', data: entry });
}

async function runDiagnostics(): Promise<DiagnosticsReport> {
  const entries = logStore ? logStore.list(400) : [];
  const logSummary = analyzeLogEntries(entries);
  const checks: DiagnosticCheck[] = [];

  // 1. Active Brain live check
  const cfg = naviBrain.getConfig();
  if (!cfg.enabled) {
    checks.push({ id: 'brain', label: 'AI Brain', status: 'warn', summary: 'Disabled — using built-in rules only.' });
  } else {
    const res = await naviBrain.testConnection();
    checks.push({
      id: 'brain',
      label: `AI Brain (${cfg.provider})`,
      status: res.ok ? 'ok' : 'error',
      summary: res.ok ? `${res.model ?? cfg.model} ready` : res.message,
      latencyMs: res.latencyMs,
      fixId: res.ok ? undefined : 'use_ollama',
      fixLabel: res.ok ? undefined : 'Use Ollama',
    });
  }

  // 2. Local Ollama check
  const ollama = await probeHttpJson('http://127.0.0.1:11434/api/tags', 2000);
  const ollamaModels = Array.isArray((ollama.body as { models?: Array<{ name?: string }> } | undefined)?.models)
    ? ((ollama.body as { models: Array<{ name?: string }> }).models.map((m) => m.name).filter(Boolean) as string[])
    : [];
  checks.push({
    id: 'ollama',
    label: 'Ollama Local',
    status: ollama.ok ? 'ok' : 'warn',
    summary: ollama.ok
      ? ollamaModels.length > 0
        ? `Running (${ollamaModels.slice(0, 2).join(', ')})`
        : 'Running (no models pulled)'
      : 'Not running on 127.0.0.1:11434',
    latencyMs: ollama.ok ? ollama.latencyMs : undefined,
  });

  // 3. OmniRoute local gateway check
  const omni = await probeHttpJson('http://127.0.0.1:20128/api/health', 2000);
  checks.push({
    id: 'omniroute',
    label: 'OmniRoute Gateway',
    status: omni.ok ? 'ok' : 'warn',
    summary: omni.ok ? 'Healthy on localhost:20128' : 'Offline (optional)',
    latencyMs: omni.ok ? omni.latencyMs : undefined,
  });

  // 4. Phone Hub check
  const hubSt = await naviHub.getStatus();
  checks.push({
    id: 'hub',
    label: 'Phone Hub',
    status: hubSt.running ? 'ok' : 'warn',
    summary: hubSt.running
      ? `Listening on ${hubSt.url ?? 'port 3780'} (${hubSt.devices.length} phone(s))`
      : 'Stopped — start to pair your phone',
    fixId: hubSt.running ? undefined : 'start_hub',
    fixLabel: hubSt.running ? undefined : 'Start Hub',
  });

  // 5. HTTPS Tunnel check
  const tSt = tunnelManager.getStatus();
  checks.push({
    id: 'tunnel',
    label: 'Mobile Data Tunnel',
    status: tSt.running ? 'ok' : tSt.installed ? 'warn' : 'warn',
    summary: tSt.running
      ? `Online (${tSt.url})`
      : tSt.installed
        ? 'cloudflared ready (tunnel off)'
        : 'cloudflared not installed',
  });

  // 6. Skills check
  const skills = skillStore.list();
  checks.push({
    id: 'skills',
    label: 'Trained Skills',
    status: skills.length > 0 ? 'ok' : 'warn',
    summary: skills.length > 0 ? `${skills.length} custom/starter task(s) loaded` : 'No tasks loaded',
    fixId: skills.length > 0 ? undefined : 'seed_skills',
    fixLabel: skills.length > 0 ? undefined : 'Seed Tasks',
  });

  // 7. Voice engine check
  const tinyStatus = getTinyAsrStatus();
  checks.push({
    id: 'voice',
    label: 'Voice Engine',
    status: !micMuted && (voiceSettings.engine === 'tinyasr' ? tinyStatus.available : voiceEngine.isListening()) ? 'ok' : 'warn',
    summary:
      voiceSettings.engine === 'tinyasr'
        ? tinyStatus.available
          ? `TinyASR On-Device ready (${voiceSettings.lang}, ${tinyStatus.models.length} models)`
          : 'TinyASR files missing — using Windows Speech'
        : voiceEngine.isListening()
          ? 'Windows Speech Recognition active'
          : 'Standby (click Start Navi)',
  });

  const hasError = checks.some((c) => c.status === 'error') || logSummary.findings.some((f) => f.severity === 'error');
  const hasWarn = checks.some((c) => c.status === 'warn') || logSummary.findings.some((f) => f.severity === 'warn');

  return {
    checkedAt: Date.now(),
    overall: hasError ? 'error' : hasWarn ? 'warn' : 'ok',
    totalLogs: entries.length,
    errorCount: logSummary.errorCount,
    warnCount: logSummary.warnCount,
    cmdCount: logSummary.cmdCount,
    checks,
    findings: logSummary.findings,
  };
}

async function applyDiagnosticFix(fixId: DiagnosticFixId): Promise<{ ok: boolean; message: string }> {
  switch (fixId) {
    case 'clear_memory':
      naviBrain.clearMemory();
      emitLog('info', 'Auto-fix: Cleared AI Brain memory');
      return { ok: true, message: 'Cleared conversation memory.' };
    case 'clear_logs':
      logStore.clear();
      emitLog('info', 'Logs cleared');
      return { ok: true, message: 'Cleared log history.' };
    case 'seed_skills': {
      skillStore.upsert('work mode', ['open github', 'open gmail', 'open calendar'], 'Open daily work tabs');
      skillStore.upsert('focus mode', ['timer 25m', 'note Focus session started'], 'Start a 25-minute Pomodoro timer');
      syncSkillsEverywhere();
      emitLog('info', 'Auto-fix: Restored starter skills');
      return { ok: true, message: 'Restored starter workflows.' };
    }
    case 'start_hub': {
      const st = await naviHub.start();
      mainWindow?.webContents.send('event:hub', st);
      emitLog('info', 'Auto-fix: Started Phone Hub', st.url ?? undefined);
      return { ok: true, message: `Phone Hub running at ${st.url ?? 'port 3780'}.` };
    }
    case 'use_ollama': {
      const saved = naviBrain.saveConfig({
        enabled: true,
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen2.5:1.5b',
        visionEnabled: false,
      });
      emitLog('info', `Auto-fix: Switched Brain to ${saved.provider} (${saved.model})`);
      return { ok: true, message: 'Switched AI Brain to local Ollama (qwen2.5:1.5b).' };
    }
  }
}

function setSpeakSynced(enabled: boolean): boolean {
  const next = Boolean(enabled);
  voiceEngine?.setSpeakEnabled(next);
  mainWindow?.webContents.send('event:speakChanged', next);
  pushOverlayState({ speakEnabled: next });
  broadcastHubState();
  emitLog('info', next ? 'Assistant voice ON' : 'Assistant audio muted (Silent Mode)');
  return next;
}

function broadcastHubState(): void {
  naviHub?.broadcast({
    type: 'state',
    data: {
      sessionState,
      muted: micMuted,
      speakEnabled: voiceEngine?.isSpeakEnabled() ?? true,
      controlEnabled: desktopAdapter?.isControlEnabled() ?? false,
      signedIn: authManager?.getStatus().signedIn ?? false,
    },
  });
}

function pushOverlayState(patch: Partial<OverlayState>): void {
  overlayState = { ...overlayState, ...patch };
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('overlay:state', overlayState);
    if (overlayState.visible) {
      if (!overlayWindow.isVisible()) overlayWindow.showInactive();
    } else if (overlayWindow.isVisible()) {
      overlayWindow.hide();
    }
  }
}

function positionOverlayOnDisplay(display: Display): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.setBounds(display.bounds);
}

async function handleRemoteCommand(cmd: RemoteCommandPayload): Promise<{ ok: boolean; message?: string }> {
  const originLabel = cmd.source === 'phone' ? '[Phone]' : '[Desktop]';

  if (cmd.action) {
    switch (cmd.action) {
      case 'stop':
        desktopAdapter.setControlEnabled(false);
        mainWindow?.webContents.send('event:control', false);
        mainWindow?.webContents.send('event:emergencyStop');
        emitLog('warn', `${originLabel} Stop requested`);
        broadcastHubState();
        return { ok: true, message: 'Stopped' };
      case 'start':
        mainWindow?.webContents.send('event:remoteStart', cmd.text ?? '');
        emitLog('info', `${originLabel} Start session requested`);
        return { ok: true, message: 'Starting session' };
      case 'mute':
        micMuted = true;
        voiceEngine?.stopListening();
        mainWindow?.webContents.send('event:setMuted', true);
        pushOverlayState({ muted: true });
        broadcastHubState();
        return { ok: true, message: 'Muted' };
      case 'unmute':
        micMuted = false;
        if (assistantMode === 'local' && sessionState === 'active' && voiceSettings.engine === 'windows') {
          void voiceEngine?.startListening();
        }
        mainWindow?.webContents.send('event:setMuted', false);
        pushOverlayState({ muted: false });
        broadcastHubState();
        return { ok: true, message: 'Unmuted' };
      case 'speak_mute':
        setSpeakSynced(false);
        return { ok: true, message: 'Assistant audio muted (Silent Mode)' };
      case 'speak_unmute':
        setSpeakSynced(true);
        return { ok: true, message: 'Assistant voice unmuted' };
      case 'control_on':
        desktopAdapter.setControlEnabled(true);
        mainWindow?.webContents.send('event:control', true);
        pushOverlayState({ controlEnabled: true });
        broadcastHubState();
        return { ok: true, message: 'Desktop control enabled' };
      case 'control_off':
        desktopAdapter.setControlEnabled(false);
        mainWindow?.webContents.send('event:control', false);
        pushOverlayState({ controlEnabled: false });
        broadcastHubState();
        return { ok: true, message: 'Read-only mode active' };
      case 'refresh_preview':
        await refreshDesktopPreview();
        return { ok: true, message: 'Preview refreshed' };
    }
  }

  if (cmd.text) {
    if (/\b(?:analyze|analyse|check)\s+logs?\b|\bhealth\s*check\b|\bdiagnostics?\b/i.test(cmd.text)) {
      const report = await runDiagnostics();
      const issues = report.findings.length;
      const msg = `Diagnostics ${report.overall.toUpperCase()}: ${report.errorCount} error(s), ${report.warnCount} warning(s), ${issues} finding(s).`;
      emitLog(report.overall === 'error' ? 'error' : report.overall === 'warn' ? 'warn' : 'cmd', `${originLabel} Diagnostics`, msg);
      return { ok: report.overall !== 'error', message: msg };
    }
    if (assistantMode === 'local' || !protocolHost || sessionState !== 'active') {
      if (assistantMode === 'local') {
        return localAssistant.run(cmd.text, cmd.source);
      }
      emitLog('info', `${originLabel} Command`, cmd.text);
      mainWindow?.webContents.send('event:remoteStart', cmd.text);
      return { ok: true, message: 'Queued and starting Navi session' };
    }
    emitLog('info', `${originLabel} Command`, cmd.text);
    try {
      await protocolHost.append(cmd.text);
      return { ok: true, message: 'Sent to active Navi session' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emitLog('warn', 'Could not send follow-up command', msg);
      return { ok: false, message: msg };
    }
  }

  return { ok: false, message: 'Empty command' };
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 740,
    minWidth: 820,
    minHeight: 600,
    backgroundColor: '#0b0c10',
    title: 'Navi — Desktop & Phone Assistant',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    stopProtocolHost();
    naviHub?.stop();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.close();
    }
  });
}

function createOverlayWindow(): void {
  const display = screen.getPrimaryDisplay();
  overlayWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));
}

async function getProtocolHostCtor(): Promise<ProtocolHostCtor> {
  if (!protocolHostCtorPromise) {
    const hostUrl = pathToFileURL(path.join(__dirname, '..', 'protocol', 'host.mjs')).href;
    protocolHostCtorPromise = importEsm(hostUrl).then((m) => m.SkydiveProtocolHost);
  }
  return protocolHostCtorPromise;
}

function stopProtocolHost(): void {
  if (protocolHost) {
    protocolHost.close();
    protocolHost = null;
  }
  desktopAdapter.releaseAll();
}

function registerIpc(): void {
  // Auth
  ipcMain.handle('auth:status', () => authManager.getStatus());
  ipcMain.handle('auth:signIn', async (_event, switchAccount: boolean) => {
    emitLog('info', switchAccount ? 'Switching ChatGPT account…' : 'Opening browser for sign-in…');
    try {
      const status = await authManager.signIn(Boolean(switchAccount));
      emitLog('info', 'Signed in', status.accountId ? `Account ID: ${status.accountId}` : undefined);
      broadcastHubState();
      return status;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emitLog('warn', 'Sign-in failed', msg);
      throw err;
    }
  });
  ipcMain.handle('auth:cancel', () => {
    authManager.cancelSignIn();
    emitLog('info', 'Sign-in cancelled');
  });
  ipcMain.handle('auth:signOut', () => {
    stopProtocolHost();
    authManager.signOut();
    emitLog('info', 'Signed out and cleared encrypted token store');
    broadcastHubState();
    return authManager.getStatus();
  });

  // Display sources
  ipcMain.handle('desktop:listSources', async (): Promise<DisplaySourceInfo[]> => {
    const displays = screen.getAllDisplays();
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 420, height: 240 },
    });
    const list = sources.map((src) => {
      const matched = displays.find((d) => String(d.id) === src.display_id) ?? displays[0];
      return {
        id: src.id,
        name: src.name,
        displayId: src.display_id,
        thumbnailDataUrl: src.thumbnail.toDataURL(),
        width: matched ? Math.round(matched.bounds.width * matched.scaleFactor) : 1280,
        height: matched ? Math.round(matched.bounds.height * matched.scaleFactor) : 720,
      };
    });
    if (list[0]) {
      latestPreviewDataUrl = list[0].thumbnailDataUrl;
      naviHub?.broadcast({ type: 'preview', dataUrl: latestPreviewDataUrl });
    }
    return list;
  });

  ipcMain.handle('desktop:getControl', () => desktopAdapter.isControlEnabled());
  ipcMain.handle('desktop:setControl', (_event, enabled: boolean) => {
    desktopAdapter.setControlEnabled(Boolean(enabled));
    const active = desktopAdapter.isControlEnabled();
    mainWindow?.webContents.send('event:control', active);
    pushOverlayState({ controlEnabled: active });
    broadcastHubState();
    return active;
  });

  // Phone Companion Hub
  ipcMain.handle('hub:status', () => naviHub.getStatus());
  ipcMain.handle('hub:start', () => naviHub.start());
  ipcMain.handle('hub:stop', () => {
    tunnelManager.stop();
    naviHub.stop();
    mainWindow?.webContents.send('event:tunnel', {
      running: false,
      url: null,
      pairUrl: null,
      qrDataUrl: null,
      error: null,
      installed: true,
    });
    emitLog('info', 'Navi Phone Hub stopped');
    return naviHub.getStatus();
  });
  ipcMain.handle('hub:rotate', async () => {
    const status = await naviHub.rotatePairing();
    const ts = tunnelManager.getStatus();
    if (ts.url) {
      mainWindow?.webContents.send('event:tunnel', await buildTunnelInfo(ts));
    }
    return status;
  });

  // One-click HTTPS Mobile Data Tunnel (Cloudflare Quick Tunnel)
  ipcMain.handle('tunnel:status', async () => buildTunnelInfo(tunnelManager.getStatus()));
  ipcMain.handle('tunnel:start', async () => {
    const hubStatus = await naviHub.start();
    emitLog('info', 'Starting HTTPS tunnel for mobile data…');
    const raw = await tunnelManager.start(hubStatus.port, (next) => {
      void buildTunnelInfo(next).then((info) => {
        mainWindow?.webContents.send('event:tunnel', info);
      });
    });
    const info = await buildTunnelInfo(raw);
    if (info.url) {
      emitLog('info', 'Mobile Data Tunnel LIVE (HTTPS)', info.url);
    } else if (info.error) {
      emitLog('warn', 'Tunnel error', info.error);
    }
    return info;
  });
  ipcMain.handle('tunnel:stop', async () => {
    tunnelManager.stop();
    emitLog('info', 'Mobile Data Tunnel stopped');
    const info = await buildTunnelInfo(tunnelManager.getStatus());
    mainWindow?.webContents.send('event:tunnel', info);
    return info;
  });
  ipcMain.on('hub:preview', (_event, dataUrl: string) => {
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
      latestPreviewDataUrl = dataUrl;
      naviHub.broadcast({ type: 'preview', dataUrl });
    }
  });

  // Assistant mode (local = zero sign-in, skydive = optional ChatGPT sign-in)
  ipcMain.handle('mode:set', (_event, mode: 'local' | 'skydive') => {
    assistantMode = mode === 'skydive' ? 'skydive' : 'local';
    emitLog('info', assistantMode === 'local' ? 'Switched to Local mode (no sign-in required)' : 'Switched to ChatGPT Skydive mode (sign-in required)');
    return assistantMode;
  });
  ipcMain.handle('mode:get', () => assistantMode);

  // Screen annotation helper & test demo from UI
  ipcMain.on('overlay:clearAnnotations', () => {
    overlayWindow?.webContents.send('overlay:annotation', { kind: 'clear' });
  });

  // Navi Brain (AI provider config, encrypted API key, test, memory reset)
  ipcMain.handle('brain:get', () => naviBrain.getConfig());
  ipcMain.handle('brain:save', (_event, payload: BrainSavePayload) => {
    const saved = naviBrain.saveConfig(payload);
    emitLog(
      'info',
      saved.enabled ? `Navi Brain set to ${saved.provider} (${saved.model})` : 'Navi Brain disabled',
    );
    return saved;
  });
  ipcMain.handle('brain:test', async () => {
    const res = await naviBrain.testConnection();
    emitLog(res.ok ? 'info' : 'warn', res.ok ? 'Navi Brain connected' : 'Navi Brain test failed', res.message);
    return res;
  });
  ipcMain.handle('brain:clearMemory', () => {
    naviBrain.clearMemory();
    emitLog('info', 'Navi Brain conversation memory cleared');
  });

  // Persistent logs & Log Analyzer / Auto-Fix
  ipcMain.handle('logs:list', () => (logStore ? logStore.list(250) : []));
  ipcMain.handle('logs:clear', () => {
    logStore?.clear();
  });
  ipcMain.handle('diag:analyze', async () => {
    const report = await runDiagnostics();
    emitLog(
      report.overall === 'error' ? 'warn' : 'info',
      `Log analysis: ${report.overall.toUpperCase()}`,
      `${report.totalLogs} logs scanned · ${report.errorCount} error(s), ${report.warnCount} warning(s), ${report.findings.length} finding(s)`,
    );
    return report;
  });
  ipcMain.handle('diag:fix', (_event, fixId: DiagnosticFixId) => applyDiagnosticFix(fixId));
  ipcMain.handle('diag:export', async () => {
    const report = await runDiagnostics();
    const text = formatReportText(report, logStore ? logStore.list(60) : []);
    clipboard.writeText(text);
    emitLog('info', 'Diagnostics report copied to clipboard');
    return { ok: true, text };
  });

  // Train Navi (custom multi-step tasks)
  ipcMain.handle('skills:list', () => skillStore.list());
  ipcMain.handle(
    'skills:save',
    (_event, payload: { trigger: string; steps: string[]; description?: string }) => {
      const saved = skillStore.upsert(payload.trigger, payload.steps, payload.description);
      syncSkillsEverywhere();
      emitLog('info', `Trained task "${saved.trigger}"`, saved.steps.join(' → '));
      return saved;
    },
  );
  ipcMain.handle('skills:delete', (_event, id: string) => {
    const ok = skillStore.removeById(id);
    if (ok) {
      syncSkillsEverywhere();
      emitLog('info', 'Removed trained task');
    }
    return ok;
  });
  ipcMain.handle('skills:run', (_event, trigger: string) => {
    return localAssistant.run(trigger, 'desktop');
  });

  // Follow-up command from desktop
  ipcMain.handle('command:send', async (_event, text: string) => {
    return handleRemoteCommand({ source: 'desktop', text: String(text ?? '').trim() });
  });

  // Voice recognition & TTS controls (TinyASR on-device WASM + Windows Speech fallback)
  ipcMain.handle('voice:getSettings', () => voiceSettings);
  ipcMain.handle('voice:setSettings', async (_event, patch: Partial<VoiceSettingsInfo>) => {
    const st = getTinyAsrStatus();
    const nextEngine: VoiceEngineMode =
      patch.engine === 'windows'
        ? 'windows'
        : patch.engine === 'tinyasr' && st.available
          ? 'tinyasr'
          : voiceSettings.engine;
    const nextLang: TinyAsrLang =
      patch.lang && VALID_VOICE_LANGS.has(patch.lang) ? patch.lang : voiceSettings.lang;
    const changedEngine = nextEngine !== voiceSettings.engine;
    saveVoiceSettings({ engine: nextEngine, lang: nextLang });
    if (changedEngine) {
      if (nextEngine === 'tinyasr') {
        voiceEngine.stopListening();
        emitLog('info', 'Switched voice engine to TinyASR (on-device)', `Language: ${nextLang}`);
      } else if (!micMuted && assistantMode === 'local' && sessionState === 'active') {
        await voiceEngine.startListening();
        emitLog('info', 'Switched voice engine to Windows Speech');
      }
    }
    return voiceSettings;
  });
  ipcMain.handle('tinyasr:status', () => getTinyAsrStatus());
  ipcMain.handle('tinyasr:readAsset', async (_event, relPath: string) => {
    const clean = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    const m = /^(wasm|models)\/([A-Za-z0-9._-]+)$/.exec(clean);
    if (!m) throw new Error('Invalid TinyASR asset path');
    const [, folder, name] = m;
    const allowed = folder === 'wasm' ? TINYASR_ALLOWED_WASM.has(name) : TINYASR_ALLOWED_MODELS.has(name);
    if (!allowed) throw new Error('TinyASR asset not allowed');
    const full = path.join(getTinyAsrDir(), folder, name);
    if (!fs.existsSync(full)) throw new Error(`TinyASR asset missing: ${name}`);
    const buf = await fs.promises.readFile(full);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });
  ipcMain.on('voice:wake', (_event, awake: boolean, seconds?: number) => {
    if (awake) {
      pushOverlayState({ visible: true, label: `Awake — Listening (${seconds ?? 5}s)…`, labelTs: Date.now() });
      naviHub?.broadcast({ type: 'hearing', text: `Listening (${seconds ?? 5}s)…` });
    } else {
      pushOverlayState({ visible: true, label: 'Say "Hello Navi"', labelTs: Date.now() });
    }
  });
  ipcMain.on('voice:hearing', (_event, partial: string) => {
    if (!partial) return;
    pushOverlayState({ visible: true, label: `Hearing: ${partial}`, labelTs: Date.now() });
    naviHub?.broadcast({ type: 'hearing', text: partial });
  });
  ipcMain.handle('voice:transcript', async (_event, text: string, meta?: { engine?: string; lang?: string; wake?: boolean }) => {
    const clean = String(text ?? '').trim();
    if (!clean) return { ok: false, message: 'Empty transcript' };
    const tag = meta?.engine === 'tinyasr' ? `[TinyASR · ${meta.lang ?? voiceSettings.lang}]` : '[Voice]';
    emitLog('info', `${tag} "${clean}"`);
    pushOverlayState({ label: `Heard: ${clean}`, labelTs: Date.now() });
    return localAssistant.run(clean, 'desktop');
  });
  ipcMain.handle('voice:start', async () => {
    micMuted = false;
    if (voiceSettings.engine === 'tinyasr' && getTinyAsrStatus().available) {
      voiceEngine.stopListening();
      pushOverlayState({ muted: false });
      broadcastHubState();
      return true;
    }
    const ok = await voiceEngine.startListening();
    pushOverlayState({ muted: !ok });
    broadcastHubState();
    return ok;
  });
  ipcMain.handle('voice:stop', () => {
    micMuted = true;
    voiceEngine.stopListening();
    pushOverlayState({ muted: true });
    broadcastHubState();
  });
  ipcMain.handle('voice:setSpeak', (_event, enabled: boolean) => {
    return setSpeakSynced(Boolean(enabled));
  });

  // Encrypted local Voiceprint ("Only obey my voice") — stored with Windows DPAPI
  const getVoiceprintPath = () => path.join(app.getPath('userData'), 'navi-voiceprint.bin');
  ipcMain.handle('voiceprint:get', (): VoiceprintProfileInfo | null => {
    const file = getVoiceprintPath();
    try {
      if (!fs.existsSync(file) || !safeStorage.isEncryptionAvailable()) return null;
      const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(file))) as VoiceprintProfileInfo;
      if (!Array.isArray(parsed?.embedding) || parsed.embedding.length < 16) return null;
      return parsed;
    } catch {
      return null;
    }
  });
  ipcMain.handle('voiceprint:save', (_event, profile: VoiceprintProfileInfo): VoiceprintProfileInfo => {
    if (!Array.isArray(profile?.embedding) || profile.embedding.length < 16) {
      throw new Error('Invalid voiceprint embedding');
    }
    const clean: VoiceprintProfileInfo = {
      enabled: Boolean(profile.enabled),
      ownerName: String(profile.ownerName ?? 'Me').trim().slice(0, 40) || 'Me',
      threshold: Math.max(0.55, Math.min(0.95, Number(profile.threshold) || 0.78)),
      embedding: profile.embedding.map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0)),
      samples: Math.max(1, Math.round(Number(profile.samples) || 1)),
      enrolledAt: Number(profile.enrolledAt) || Date.now(),
    };
    if (safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(getVoiceprintPath(), safeStorage.encryptString(JSON.stringify(clean)));
    }
    emitLog('info', 'Voiceprint saved (encrypted locally)', `${clean.ownerName} · ${clean.enabled ? 'LOCK ON' : 'LOCK OFF'} · threshold ${Math.round(clean.threshold * 100)}%`);
    return clean;
  });
  ipcMain.handle('voiceprint:clear', () => {
    const file = getVoiceprintPath();
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // ignore unlink errors
    }
    emitLog('info', 'Voiceprint cleared');
  });

  // Start local session (no sign-in needed!)
  ipcMain.handle('local:start', async (_event, req: { sourceId: string; task?: string; muted?: boolean }) => {
    const displays = screen.getAllDisplays();
    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    const chosen = sources.find((s) => s.id === req.sourceId);
    currentDisplay =
      (chosen && displays.find((d) => String(d.id) === chosen.display_id)) ?? screen.getPrimaryDisplay();
    desktopAdapter.setTargetDisplay(currentDisplay);
    positionOverlayOnDisplay(currentDisplay);
    desktopAdapter.setFrameSize(
      Math.round(currentDisplay.bounds.width * currentDisplay.scaleFactor),
      Math.round(currentDisplay.bounds.height * currentDisplay.scaleFactor),
    );
    sessionState = 'active';
    micMuted = Boolean(req.muted);
    pushOverlayState({ visible: true, sessionState: 'active', muted: micMuted, label: 'Navi Local active' });
    broadcastHubState();
    emitLog('info', 'Navi Local session active (no sign-in required)', 'Speak into your mic or type a command (try "help", "hello", or "open navi folder").');

    if (!micMuted) {
      if (voiceSettings.engine === 'tinyasr' && getTinyAsrStatus().available) {
        voiceEngine.stopListening();
        emitLog('info', `On-device TinyASR listening ON (${voiceSettings.lang})`, 'Zero audio leaves your PC.');
      } else {
        const ok = await voiceEngine.startListening();
        if (ok) {
          emitLog('info', 'Offline voice listening ON (Windows Speech)');
        }
      }
    }

    if (req.task?.trim()) {
      await localAssistant.run(req.task.trim(), 'desktop');
    } else {
      mainWindow?.webContents.send('event:speakActive', true);
      await voiceEngine.speak('Hi, I am Navi. I am listening.');
      setTimeout(() => mainWindow?.webContents.send('event:speakActive', false), 2200);
    }
  });

  // Signaling
  ipcMain.handle('signaling:offer', async (_event, req: SignalingOfferRequest) => {
    const token = await authManager.getValidToken(Boolean(req.forceRefresh));
    try {
      return await postSkydiveOffer(req, token);
    } catch (err) {
      if (err instanceof SignalingError) {
        emitLog('error', err.message, err.isAccessDenied ? 'Skydive access required on this account/region.' : undefined);
      }
      throw err;
    }
  });

  // Protocol host lifecycle
  ipcMain.handle(
    'protocol:start',
    async (_event, req: { sessionId: string; task: string; ink: boolean; sourceId: string }) => {
      stopProtocolHost();

      const displays = screen.getAllDisplays();
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const chosen = sources.find((s) => s.id === req.sourceId);
      currentDisplay =
        (chosen && displays.find((d) => String(d.id) === chosen.display_id)) ?? screen.getPrimaryDisplay();
      desktopAdapter.setTargetDisplay(currentDisplay);
      positionOverlayOnDisplay(currentDisplay);

      const HostCtor = await getProtocolHostCtor();
      protocolHost = new HostCtor({
        voice: req.task === '',
        ink: req.ink,
        onSend: (raw) => mainWindow?.webContents.send('protocol:send', raw),
        onReady: () => {
          sessionState = 'active';
          emitLog('info', 'Navi session ready');
          mainWindow?.webContents.send('protocol:ready');
          pushOverlayState({ visible: true, sessionState: 'active' });
          broadcastHubState();
        },
        onEnd: (info) => {
          protocolHost = null;
          desktopAdapter.releaseAll();
          sessionState = info.isError ? 'error' : 'idle';
          mainWindow?.webContents.send('protocol:end', info);
          pushOverlayState({ visible: false, sessionState, label: '' });
          broadcastHubState();
        },
        onDispatch: (method, params) => desktopAdapter.dispatch(method, params),
      });

      await protocolHost.start({
        sessionId: req.sessionId,
        task: req.task,
        ink: req.ink,
      });
    },
  );

  ipcMain.on('protocol:frame', (_event, meta: FrameMeta) => {
    desktopAdapter.setFrameSize(meta.width, meta.height);
    void protocolHost?.onFrame(meta);
  });

  ipcMain.on('protocol:event', (_event, raw: string) => {
    void protocolHost?.onDataChannelMessage(raw);
  });

  ipcMain.on('protocol:interrupt', () => {
    protocolHost?.interrupt();
  });

  ipcMain.handle('protocol:stop', (_event, reason?: string) => {
    stopProtocolHost();
    voiceEngine?.stopListening();
    sessionState = 'idle';
    if (reason) emitLog('info', 'Session stopped', reason);
    pushOverlayState({ visible: false, sessionState: 'idle', label: '' });
    broadcastHubState();
  });

  ipcMain.on('session:state', (_event, state: SessionState) => {
    sessionState = state;
    pushOverlayState({
      visible: state === 'connecting' || state === 'active',
      sessionState: state,
    });
    broadcastHubState();
  });

  ipcMain.on('session:muted', (_event, muted: boolean) => {
    micMuted = Boolean(muted);
    pushOverlayState({ muted: micMuted });
    broadcastHubState();
  });

  ipcMain.on('log:push', (_event, payload: { level: LogLevel; title: string; detail?: string }) => {
    emitLog(payload.level, payload.title, payload.detail);
  });

  // Overlay IPC
  ipcMain.on('overlay:stop', () => {
    mainWindow?.webContents.send('event:emergencyStop');
  });
  ipcMain.on('overlay:toggleMute', () => {
    mainWindow?.webContents.send('event:toggleMute');
  });
  ipcMain.on('overlay:showMain', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

app.whenReady().then(() => {
  authManager = new AuthManager();
  desktopAdapter = new DesktopAdapter({
    onLog: emitLog,
    onInk: (ink: InkPayload, frameWidth: number, frameHeight: number) => {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send('overlay:ink', { ink, frameWidth, frameHeight });
      }
    },
    onLabel: (text: string) => {
      pushOverlayState({ label: text, labelTs: Date.now() });
    },
    onCursor: (payload: CursorPayload) => {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send('overlay:cursor', payload);
      }
    },
  });

  voiceSettings = loadVoiceSettings();

  logStore = new LogStore(app.getPath('userData'));
  skillStore = new SkillStore(path.join(app.getPath('userData'), 'navi-skills.json'));
  naviBrain = new NaviBrain(app.getPath('userData'), {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (data) => safeStorage.decryptString(data),
  });

  voiceEngine = new WindowsVoiceEngine({
    onStatus: (status, detail) => {
      mainWindow?.webContents.send('event:voiceStatus', { status, detail });
      if (status === 'error' && detail) {
        emitLog('warn', 'Voice engine error', detail);
      }
    },
    onWakeState: (awake, seconds) => {
      if (awake) {
        pushOverlayState({ visible: true, label: `Awake — Listening (${seconds ?? 5}s)…`, labelTs: Date.now() });
        mainWindow?.webContents.send('event:voiceStatus', { status: 'listening', detail: `Awake (${seconds ?? 5}s) — speak command` });
        naviHub?.broadcast({ type: 'hearing', text: `Listening (${seconds ?? 5}s)…` });
      } else {
        pushOverlayState({ visible: true, label: 'Say "Hello Navi"', labelTs: Date.now() });
        mainWindow?.webContents.send('event:voiceStatus', { status: 'idle', detail: 'Say "Hello Navi", "Hay Navi", or "Navi"' });
      }
    },
    onHearing: (partial) => {
      pushOverlayState({ visible: true, label: `Hearing: ${partial}`, labelTs: Date.now() });
      naviHub?.broadcast({ type: 'hearing', text: partial });
    },
    onRejected: (heard, confidence) => {
      const confPct = typeof confidence === 'number' ? ` (${(confidence * 100).toFixed(0)}%)` : '';
      emitLog(
        'info',
        "[Voice] Didn't catch command",
        heard ? `Closest match: "${heard}"${confPct} — try again` : 'Unclear audio — say it again clearly',
      );
      pushOverlayState({ visible: true, label: "Didn't catch that — try again", labelTs: Date.now() });
    },
    onTranscript: (text, confidence) => {
      emitLog('info', `[Voice] "${text}"`, `confidence ${(confidence * 100).toFixed(0)}%`);
      pushOverlayState({ label: `Heard: ${text}`, labelTs: Date.now() });
      void localAssistant.run(text, 'desktop');
    },
  });
  voiceEngine.setCustomPhrases(skillStore.triggers());

  localAssistant = new LocalAssistant({
    notesPath: path.join(app.getPath('userData'), 'navi-notes.json'),
    skillStore,
    brain: naviBrain,
    captureScreen: captureScreenForVision,
    openExternal: (url) => shell.openExternal(url),
    openPath: (targetPath) => shell.openPath(targetPath),
    copyToClipboard: (text) => clipboard.writeText(text),
    readClipboard: () => clipboard.readText(),
    onSetSpeak: (enabled) => {
      setSpeakSynced(enabled);
    },
    onOverlayTheme: (theme) => {
      pushOverlayState({ visible: true, theme });
      emitLog('info', 'Overlay appearance updated', theme.mode ? `Mode: ${theme.mode}` : `Accent: ${theme.accent ?? 'default'}`);
    },
    refreshPreview: refreshDesktopPreview,
    dispatchDesktop: (method, params) => desktopAdapter.dispatch(method, params),
    onLabel: (text) => pushOverlayState({ label: text, labelTs: Date.now() }),
    onAnnotate: (annotation: OverlayAnnotation) => {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        if (!overlayWindow.isVisible()) overlayWindow.showInactive();
        overlayWindow.webContents.send('overlay:annotation', annotation);
      }
    },
    onReply: (text) => {
      mainWindow?.webContents.send('event:speakActive', true);
      void voiceEngine?.speak(text);
      const estMs = Math.min(8000, Math.max(1200, text.length * 60));
      setTimeout(() => mainWindow?.webContents.send('event:speakActive', false), estMs);
      naviHub?.broadcast({ type: 'reply', text });
    },
    onInterrupt: () => {
      voiceEngine?.stopSpeaking();
    },
    onThinking: (thinking, label) => {
      if (thinking && label) {
        pushOverlayState({ visible: true, label, labelTs: Date.now() });
      }
      naviHub?.broadcast({ type: 'thinking', active: thinking, label: label ?? '' });
    },
    onSkillsChanged: syncSkillsEverywhere,
    onLog: emitLog,
    getStatusSummary: () =>
      `Mode: ${assistantMode} | State: ${sessionState} | Voice: ${micMuted ? 'MUTED' : voiceSettings.engine === 'tinyasr' ? `TinyASR (${voiceSettings.lang})` : voiceEngine.isListening() ? 'Windows Speech' : 'OFF'} | Vision: ${naviBrain.getConfig().visionEnabled ? 'ON' : 'OFF'} | Tasks: ${skillStore.list().length} | Control: ${desktopAdapter.isControlEnabled() ? 'ON' : 'GUIDE/RO'}`,
    isGuideOnly: () => !desktopAdapter.isControlEnabled(),
  });

  const hubCredsPath = path.join(app.getPath('userData'), 'navi-hub.bin');
  naviHub = new NaviHub(
    path.join(__dirname, '..', 'mobile'),
    {
      getSnapshot: () => ({
        sessionState,
        muted: micMuted,
        speakEnabled: voiceEngine?.isSpeakEnabled() ?? true,
        controlEnabled: desktopAdapter.isControlEnabled(),
        signedIn: authManager.getStatus().signedIn,
        previewDataUrl: latestPreviewDataUrl,
        skills: skillStore.list(),
        logs: logStore ? logStore.list(80) : [],
      }),
      onRemoteCommand: handleRemoteCommand,
      onDevicesChanged: (devices) => {
        mainWindow?.webContents.send('event:devices', devices);
      },
      onLog: emitLog,
      loadCredentials: () => {
        try {
          if (!fs.existsSync(hubCredsPath) || !safeStorage.isEncryptionAvailable()) return null;
          return JSON.parse(safeStorage.decryptString(fs.readFileSync(hubCredsPath))) as { token: string; pin: string };
        } catch {
          return null;
        }
      },
      saveCredentials: (creds) => {
        if (!safeStorage.isEncryptionAvailable()) return;
        fs.writeFileSync(hubCredsPath, safeStorage.encryptString(JSON.stringify(creds)));
      },
    },
    3780,
    getTinyAsrDir(),
  );

  registerIpc();
  createMainWindow();
  createOverlayWindow();

  // Auto-start Phone Hub WebSocket immediately on open so paired phones connect automatically!
  void naviHub.start().then((status) => {
    mainWindow?.webContents.send('event:hub', status);
    emitLog('info', 'WebSocket Hub ready on startup', status.url ?? undefined);
  }).catch((err) => {
    emitLog('warn', 'Could not auto-start Phone Hub', err instanceof Error ? err.message : String(err));
  });

  const registered = globalShortcut.register('CommandOrControl+Shift+X', () => {
    desktopAdapter.setControlEnabled(false);
    mainWindow?.webContents.send('event:control', false);
    mainWindow?.webContents.send('event:emergencyStop');
    emitLog('warn', 'Emergency stop triggered (Ctrl+Shift+X)');
    broadcastHubState();
  });
  if (!registered) {
    emitLog('warn', 'Could not register global shortcut Ctrl+Shift+X');
  }

  // Skydive-style Windows session shortcut (Ctrl+Shift+Space): bring Navi forward & ready to listen
  const sessionKeyOk = globalShortcut.register('CommandOrControl+Shift+Space', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    pushOverlayState({ visible: true, label: 'Navi Ready — say "Hello Navi" or type', labelTs: Date.now() });
    if (assistantMode === 'local' && sessionState === 'active' && !micMuted) {
      void voiceEngine?.startListening();
    }
  });
  if (!sessionKeyOk) {
    emitLog('warn', 'Could not register global shortcut Ctrl+Shift+Space');
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  stopProtocolHost();
  tunnelManager.stop();
  voiceEngine?.dispose();
  localAssistant?.dispose();
  naviHub?.stop();
  desktopAdapter?.dispose();
  authManager?.cancelSignIn();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
