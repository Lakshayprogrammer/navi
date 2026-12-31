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
import { LocalAssistant } from './localAssistant';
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
  TunnelStatusInfo,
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
let localAssistant: LocalAssistant;
let voiceEngine: WindowsVoiceEngine;
let naviHub: NaviHub;
const tunnelManager = new TunnelManager();
let assistantMode: 'local' | 'skydive' = 'local';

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

let logSeq = 0;
const recentLogs: LogEntry[] = [];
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
  const entry: LogEntry = { id: ++logSeq, ts: Date.now(), level, title, detail };
  recentLogs.push(entry);
  if (recentLogs.length > 150) recentLogs.shift();
  mainWindow?.webContents.send('event:log', entry);
  naviHub?.broadcast({ type: 'log', data: entry });
}

function broadcastHubState(): void {
  naviHub?.broadcast({
    type: 'state',
    data: {
      sessionState,
      muted: micMuted,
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
        if (assistantMode === 'local' && sessionState === 'active') {
          void voiceEngine?.startListening();
        }
        mainWindow?.webContents.send('event:setMuted', false);
        pushOverlayState({ muted: false });
        broadcastHubState();
        return { ok: true, message: 'Unmuted' };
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

  // Offline Windows voice recognition & TTS controls
  ipcMain.handle('voice:start', async () => {
    micMuted = false;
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
    voiceEngine.setSpeakEnabled(Boolean(enabled));
    return voiceEngine.isSpeakEnabled();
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
      const ok = await voiceEngine.startListening();
      if (ok) {
        emitLog('info', 'Offline voice listening ON (Windows Speech)');
      }
    }

    if (req.task?.trim()) {
      await localAssistant.run(req.task.trim(), 'desktop');
    } else {
      await voiceEngine.speak('Hi, I am Navi. I am listening.');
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
    onHearing: (partial) => {
      pushOverlayState({ visible: true, label: `Hearing: ${partial}`, labelTs: Date.now() });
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
      void voiceEngine?.speak(text);
    },
    onInterrupt: () => {
      voiceEngine?.stopSpeaking();
    },
    onThinking: (thinking, label) => {
      if (thinking && label) {
        pushOverlayState({ visible: true, label, labelTs: Date.now() });
      }
    },
    onSkillsChanged: syncSkillsEverywhere,
    onLog: emitLog,
    getStatusSummary: () =>
      `Mode: ${assistantMode} | State: ${sessionState} | Voice: ${voiceEngine.isListening() ? 'LISTENING' : 'OFF'} | Vision: ${naviBrain.getConfig().visionEnabled ? 'ON' : 'OFF'} | Tasks: ${skillStore.list().length} | Control: ${desktopAdapter.isControlEnabled() ? 'ON' : 'GUIDE/RO'}`,
    isGuideOnly: () => !desktopAdapter.isControlEnabled(),
  });

  naviHub = new NaviHub(path.join(__dirname, '..', 'mobile'), {
    getSnapshot: () => ({
      sessionState,
      muted: micMuted,
      controlEnabled: desktopAdapter.isControlEnabled(),
      signedIn: authManager.getStatus().signedIn,
      previewDataUrl: latestPreviewDataUrl,
      skills: skillStore.list(),
      logs: recentLogs.slice(-80),
    }),
    onRemoteCommand: handleRemoteCommand,
    onDevicesChanged: (devices) => {
      mainWindow?.webContents.send('event:devices', devices);
    },
    onLog: emitLog,
  });

  registerIpc();
  createMainWindow();
  createOverlayWindow();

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
