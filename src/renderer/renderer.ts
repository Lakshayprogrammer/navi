import { injectSkydiveSei } from './sei.js';
import { inferMoodFromText, NaviMascot, type MascotMood } from './mascot.js';
import { TinyAsrClient, type TinyAsrLang } from './tinyasr.js';
import {
  averageVoiceprints,
  DEFAULT_VOICE_THRESHOLD,
  extractVoiceprint,
  MIN_ENROLL_VOICED_SEC,
  recordVoiceSample,
  type VoiceprintProfile,
} from './voiceprint.js';
import type {
  BrainConfigInfo,
  BrainProvider,
  ConnectedDevice,
  DiagnosticFixId,
  DiagnosticsReportInfo,
  DisplaySourceInfo,
  LogEntry,
  NaviSkillInfo,
  PhoneHubStatus,
  SessionState,
  TunnelStatusInfo,
  VoiceEngineMode,
} from './env.js';

const BRAIN_PRESETS: Record<BrainProvider, { baseUrl: string; model: string; vision: boolean }> = {
  nvidia: {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    vision: true,
  },
  omniroute: { baseUrl: 'http://127.0.0.1:20128/v1', model: 'auto', vision: true },
  ollama: { baseUrl: 'http://127.0.0.1:11434', model: 'auto', vision: false },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    vision: true,
  },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free', vision: true },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', vision: false },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', vision: true },
  custom: { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model', vision: true },
};

interface EncodedVideoChunkLike {
  data: ArrayBuffer;
  timestamp: number;
}

interface EncodedSenderLike extends RTCRtpSender {
  createEncodedStreams?: () => {
    readable: ReadableStream<EncodedVideoChunkLike>;
    writable: WritableStream<EncodedVideoChunkLike>;
  };
}

const api = window.dots;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const headerOrb = $('headerOrb');
const heroMascotEl = $('heroMascot');
const mascotTitle = $('mascotTitle');
const mascotSub = $('mascotSub');
const mascotMoodPill = $('mascotMoodPill');
const btnThemeToggle = $<HTMLButtonElement>('btnThemeToggle');
const brainBadge = $('brainBadge');
const phoneBadge = $('phoneBadge');
const authBadge = $('authBadge');
const btnSignIn = $<HTMLButtonElement>('btnSignIn');
const btnSwitchAccount = $<HTMLButtonElement>('btnSwitchAccount');
const btnSignOut = $<HTMLButtonElement>('btnSignOut');
const btnEmergencyKill = $<HTMLButtonElement>('btnEmergencyKill');
const statePill = $('statePill');
const stageModeBadge = $('stageModeBadge');
const modeSelect = $<HTMLSelectElement>('modeSelect');
const voiceEngineSelect = $<HTMLSelectElement>('voiceEngineSelect');
const voiceLangSelect = $<HTMLSelectElement>('voiceLangSelect');
const chkVoiceLock = $<HTMLInputElement>('chkVoiceLock');
const voiceLockBadge = $('voiceLockBadge');
const voiceLockSens = $<HTMLSelectElement>('voiceLockSens');
const voiceLockHint = $('voiceLockHint');
const btnEnrollVoice = $<HTMLButtonElement>('btnEnrollVoice');
const btnClearVoice = $<HTMLButtonElement>('btnClearVoice');
const sourceSelect = $<HTMLSelectElement>('sourceSelect');
const btnRefreshSources = $<HTMLButtonElement>('btnRefreshSources');
const btnClearDrawings = $<HTMLButtonElement>('btnClearDrawings');
const sourcePreview = $<HTMLImageElement>('sourcePreview');
const sourceMeta = $('sourceMeta');
const taskInput = $<HTMLTextAreaElement>('taskInput');
const chkSpeak = $<HTMLInputElement>('chkSpeak');
const chkVisionLive = $<HTMLInputElement>('chkVisionLive');
const chkInk = $<HTMLInputElement>('chkInk');
const chkMuted = $<HTMLInputElement>('chkMuted');
const chkControl = $<HTMLInputElement>('chkControl');
const safetyNotice = $('safetyNotice');
const btnStart = $<HTMLButtonElement>('btnStart');
const btnMute = $<HTMLButtonElement>('btnMute');
const btnStop = $<HTMLButtonElement>('btnStop');
const btnClearLog = $<HTMLButtonElement>('btnClearLog');
const btnClearLogMini = $<HTMLButtonElement>('btnClearLogMini');
const btnAnalyzeLogs = $<HTMLButtonElement>('btnAnalyzeLogs');
const btnExportDiag = $<HTMLButtonElement>('btnExportDiag');
const diagCard = $('diagCard');
const diagHeadline = $('diagHeadline');
const diagOverallBadge = $('diagOverallBadge');
const diagChecks = $('diagChecks');
const diagFindings = $('diagFindings');
const logSearchInput = $<HTMLInputElement>('logSearchInput');
const btnToggleHub = $<HTMLButtonElement>('btnToggleHub');
const btnToggleTunnel = $<HTMLButtonElement>('btnToggleTunnel');
const btnRotateHub = $<HTMLButtonElement>('btnRotateHub');
const hubIdle = $('hubIdle');
const hubActive = $('hubActive');
const hubQr = $<HTMLImageElement>('hubQr');
const hubUrl = $('hubUrl');
const hubPin = $('hubPin');
const hubPhones = $('hubPhones');
const hubDevices = $('hubDevices');
const btnCopyUrl = $<HTMLButtonElement>('btnCopyUrl');
const btnCopyPin = $<HTMLButtonElement>('btnCopyPin');
const btnCopyTunnel = $<HTMLButtonElement>('btnCopyTunnel');
const skillCount = $('skillCount');
const chkBrainEnabled = $<HTMLInputElement>('chkBrainEnabled');
const chkBrainVision = $<HTMLInputElement>('chkBrainVision');
const brainProvider = $<HTMLSelectElement>('brainProvider');
const brainModel = $<HTMLInputElement>('brainModel');
const brainBaseUrl = $<HTMLInputElement>('brainBaseUrl');
const brainApiKey = $<HTMLInputElement>('brainApiKey');
const btnSaveBrain = $<HTMLButtonElement>('btnSaveBrain');
const btnTestBrain = $<HTMLButtonElement>('btnTestBrain');
const btnClearMemory = $<HTMLButtonElement>('btnClearMemory');
const brainStatus = $('brainStatus');
const skillTrigger = $<HTMLInputElement>('skillTrigger');
const skillSteps = $<HTMLTextAreaElement>('skillSteps');
const btnSaveSkill = $<HTMLButtonElement>('btnSaveSkill');
const skillList = $('skillList');
const followUpInput = $<HTMLInputElement>('followUpInput');
const btnSendFollowUp = $<HTMLButtonElement>('btnSendFollowUp');
const logList = $('logList');
const logListMini = $('logListMini');
const remoteAudio = $<HTMLAudioElement>('remoteAudio');

let sources: DisplaySourceInfo[] = [];
let sessionState: SessionState = 'idle';
let hubRunning = false;
let tunnelRunning = false;
let lastHubStatus: PhoneHubStatus | null = null;
let currentMode: 'local' | 'skydive' = 'local';
let currentBrainCfg: BrainConfigInfo | null = null;
let pc: RTCPeerConnection | null = null;
let dc: RTCDataChannel | null = null;
let screenStream: MediaStream | null = null;
let micStream: MediaStream | null = null;
let micTrack: MediaStreamTrack | null = null;
let muted = false;
let voiceEngineMode: VoiceEngineMode = 'tinyasr';
let voiceLang: TinyAsrLang = 'hi';
let tinyAsrAvailable = false;
let voiceprintProfile: VoiceprintProfile | null = null;

function updateVoiceLockUi(extra?: string): void {
  if (!voiceprintProfile) {
    chkVoiceLock.checked = false;
    chkVoiceLock.disabled = true;
    btnClearVoice.hidden = true;
    voiceLockBadge.textContent = 'Not enrolled';
    voiceLockBadge.className = 'chip-pill';
    voiceLockHint.textContent = extra ?? 'Optional local voice filter — ignores TV and background voices (not cryptographic auth).';
    return;
  }
  chkVoiceLock.disabled = false;
  chkVoiceLock.checked = voiceprintProfile.enabled;
  btnClearVoice.hidden = false;
  voiceLockSens.value = String(voiceprintProfile.threshold.toFixed(2));
  voiceLockBadge.textContent = voiceprintProfile.enabled
    ? `Locked (${voiceprintProfile.samples}x · ${Math.round(voiceprintProfile.threshold * 100)}%)`
    : 'Enrolled (off)';
  voiceLockBadge.className = voiceprintProfile.enabled ? 'chip-pill ok' : 'chip-pill';
  if (extra) voiceLockHint.textContent = extra;
  else voiceLockHint.textContent = voiceprintProfile.enabled
    ? 'Active on TinyASR — unrecognized voices are ignored locally.'
    : 'Voiceprint saved locally (DPAPI encrypted). Turn on "Only my voice" to activate.';
}

const tinyAsr = new TinyAsrClient({
  readAsset: (relPath) => api.readTinyAsrAsset(relPath),
  getVoiceprint: () => voiceprintProfile,
  lang: 'hi',
  callbacks: {
    onStatus: (status, detail) => {
      if (currentMode === 'local' && sessionState === 'active' && voiceEngineMode === 'tinyasr') {
        if (status === 'loading') setMascotMood('thinking', detail || 'Loading TinyASR…');
        else if (status === 'listening') setMascotMood('listening', detail || `TinyASR ready (${voiceLang})`);
        else if (status === 'error') {
          setMascotMood('error', detail || 'TinyASR error', 3000);
          api.log('warn', 'TinyASR error', detail);
        } else {
          setMascotMood(muted ? 'muted' : 'idle', muted ? 'Mic muted' : (detail || 'Say "Hello Navi"'));
        }
      }
    },
    onWakeState: (awake, seconds) => {
      api.notifyVoiceWake(awake, seconds);
      if (awake) setMascotMood('listening', `Awake (${seconds ?? 5}s) — speak command`);
      else setMascotMood(muted ? 'muted' : 'idle', 'Say "Hello Navi", "Hay Navi", or "Navi"');
    },
    onHearing: (partial) => {
      api.notifyVoiceHearing(partial);
      setMascotMood('listening', `Hearing: ${partial}`);
    },
    onVoiceVerify: (outcome, heardText) => {
      if (!outcome.checked) return;
      const pct = Math.round(outcome.score * 100);
      if (outcome.matched) {
        voiceLockBadge.textContent = `Verified ${pct}%`;
        voiceLockBadge.className = 'chip-pill ok';
      } else {
        voiceLockBadge.textContent = `Blocked ${pct}%`;
        voiceLockBadge.className = 'chip-pill';
        setMascotMood('idle', `Ignored unknown voice (${pct}% match)`, 2400);
        api.log('blocked', `[Voice Lock] Ignored unknown speaker (${pct}% < ${Math.round(outcome.threshold * 100)}%)`, `"${heardText}"`);
      }
    },
    onCommand: (text, meta) => {
      void api.submitVoiceTranscript(text, { engine: 'tinyasr', lang: meta.lang, wake: meta.wakeOnly });
    },
  },
});

async function syncTinyAsrMic(): Promise<void> {
  const shouldRun = currentMode === 'local' && sessionState === 'active' && !muted && voiceEngineMode === 'tinyasr' && tinyAsrAvailable;
  if (shouldRun) {
    try {
      await tinyAsr.start();
    } catch (err) {
      api.log('warn', 'TinyASR could not start — falling back to Windows Speech', err instanceof Error ? err.message : String(err));
      voiceEngineMode = 'windows';
      voiceEngineSelect.value = 'windows';
      voiceLangSelect.hidden = true;
      await api.setVoiceSettings({ engine: 'windows' });
      await api.startVoice();
    }
  } else {
    tinyAsr.stop();
  }
}

// Live morphing pearlescent mascots (rail + hero)
const railMascot = new NaviMascot(headerOrb, { trackPointer: true });
const heroMascot = new NaviMascot(heroMascotEl, { trackPointer: true });

const MOOD_TITLES: Record<MascotMood, string> = {
  idle: 'Navi Ready',
  listening: 'Listening…',
  thinking: 'Thinking…',
  speaking: 'Speaking…',
  acting: 'Executing…',
  guiding: 'Seeing Screen…',
  happy: 'Done!',
  error: 'Oops — check log',
  muted: 'Mic Muted',
};

function setMascotMood(mood: MascotMood, subtitle?: string, revertAfterMs?: number): void {
  const baseMood: MascotMood =
    muted && sessionState === 'active'
      ? 'muted'
      : sessionState === 'active'
        ? 'listening'
        : 'idle';
  railMascot.setMood(mood, revertAfterMs, baseMood);
  heroMascot.setMood(mood, revertAfterMs, baseMood);
  mascotMoodPill.textContent = mood;
  mascotTitle.textContent = MOOD_TITLES[mood];
  if (subtitle) mascotSub.textContent = subtitle.slice(0, 68);
  if (revertAfterMs) {
    window.setTimeout(() => {
      const cur = heroMascot.getMood();
      mascotMoodPill.textContent = cur;
      mascotTitle.textContent = MOOD_TITLES[cur];
    }, revertAfterMs + 40);
  }
}

// Seamless Light / Dark Liquid Glass theme toggle
function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.dataset.theme = theme;
  btnThemeToggle.textContent = theme === 'dark' ? '☀' : '☾';
  btnThemeToggle.title = theme === 'dark' ? 'Switch to Light Liquid Glass' : 'Switch to Dark Liquid Glass';
  try {
    window.localStorage.setItem('navi-theme', theme);
  } catch {}
}

const initialTheme: 'dark' | 'light' = (() => {
  try {
    const saved = window.localStorage.getItem('navi-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {}
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
})();
applyTheme(initialTheme);

btnThemeToggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  setMascotMood('happy', next === 'light' ? 'Light Liquid Glass active' : 'Dark Liquid Glass active', 1600);
});
let frameSeq = 0;
let lastFrameMetaAt = 0;
let inputWindow = 1;
let sessionTimer: number | null = null;

// Navigation rail tab switching
document.querySelectorAll<HTMLButtonElement>('.nav-btn[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.nav-btn[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-view').forEach((v) => v.classList.toggle('active', v.id === `tab-${tab}`));
  });
});

// Quick Skydive prompt chips
document.querySelectorAll<HTMLButtonElement>('.qchip[data-cmd]').forEach((chip) => {
  chip.addEventListener('click', () => {
    const cmd = chip.dataset.cmd;
    if (cmd) void api.sendFollowUp(cmd);
  });
});

function createLogNode(entry: LogEntry): HTMLDivElement {
  const item = document.createElement('div');
  item.className = `log-item ${entry.level}`;
  const head = document.createElement('div');
  head.className = 'head';
  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = entry.title;
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = new Date(entry.ts).toLocaleTimeString();
  head.append(title, time);
  item.append(head);
  if (entry.detail) {
    const detail = document.createElement('div');
    detail.className = 'detail';
    detail.textContent = entry.detail;
    item.append(detail);
  }
  return item;
}

let allLogs: LogEntry[] = [];
let logLevelFilter: 'all' | 'cmd' | 'warn' | 'error' = 'all';

function matchesLogFilter(entry: LogEntry): boolean {
  if (logLevelFilter !== 'all' && entry.level !== logLevelFilter) return false;
  const q = logSearchInput.value.trim().toLowerCase();
  if (!q) return true;
  return `${entry.title} ${entry.detail ?? ''}`.toLowerCase().includes(q);
}

function renderFilteredLogs(): void {
  logList.innerHTML = '';
  const visible = allLogs.filter(matchesLogFilter).slice(-250);
  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'log-empty';
    empty.textContent = allLogs.length === 0 ? 'Command Navi from this desktop or pair your phone.' : 'No logs match this filter.';
    logList.append(empty);
    return;
  }
  for (const e of visible) {
    logList.append(createLogNode(e));
  }
  logList.scrollTop = logList.scrollHeight;
}

function appendLog(entry: LogEntry): void {
  allLogs.push(entry);
  if (allLogs.length > 400) allLogs = allLogs.slice(-400);

  if (matchesLogFilter(entry)) {
    const empty = logList.querySelector('.log-empty, .empty-state');
    if (empty) empty.remove();
    logList.append(createLogNode(entry));
    while (logList.children.length > 250) logList.firstElementChild?.remove();
    logList.scrollTop = logList.scrollHeight;
  }

  const miniEmpty = logListMini.querySelector('.log-empty, .empty-state');
  if (miniEmpty) miniEmpty.remove();
  logListMini.append(createLogNode(entry));
  while (logListMini.children.length > 60) logListMini.firstElementChild?.remove();
  logListMini.scrollTop = logListMini.scrollHeight;

  const combined = `${entry.title} ${entry.detail ?? ''}`;
  const inferred = inferMoodFromText(combined, entry.level);
  setMascotMood(inferred, entry.title, inferred === 'error' ? 2800 : 2200);
}

function renderDiagnostics(report: DiagnosticsReportInfo): void {
  diagCard.hidden = false;
  diagHeadline.textContent = `Diagnostics · ${report.totalLogs} logs (${report.errorCount} err, ${report.warnCount} warn)`;
  diagOverallBadge.textContent = report.overall.toUpperCase();
  diagOverallBadge.className = `chip-pill ${report.overall === 'ok' ? 'ok' : ''}`;

  diagChecks.innerHTML = '';
  for (const c of report.checks) {
    const card = document.createElement('div');
    card.className = `dcheck ${c.status}`;
    const head = document.createElement('div');
    head.className = 'dcheck-head';
    const lbl = document.createElement('span');
    lbl.textContent = c.label;
    const st = document.createElement('span');
    st.className = 'dcheck-st';
    st.textContent = c.latencyMs !== undefined ? `${c.status.toUpperCase()} · ${c.latencyMs}ms` : c.status.toUpperCase();
    head.append(lbl, st);
    const sum = document.createElement('div');
    sum.className = 'dcheck-sum';
    sum.textContent = c.summary;
    card.append(head, sum);
    if (c.fixId && c.fixLabel) {
      const fixBtn = document.createElement('button');
      fixBtn.className = 'btn primary xs';
      fixBtn.textContent = c.fixLabel;
      fixBtn.addEventListener('click', () => void triggerDiagnosticFix(c.fixId!));
      card.append(fixBtn);
    }
    diagChecks.append(card);
  }

  diagFindings.innerHTML = '';
  for (const f of report.findings) {
    const row = document.createElement('div');
    row.className = `dfind ${f.severity}`;
    const txt = document.createElement('div');
    txt.className = 'dfind-txt';
    const title = document.createElement('strong');
    title.textContent = `${f.title} (×${f.count})`;
    const sub = document.createElement('span');
    sub.textContent = f.suggestion;
    txt.append(title, sub);
    row.append(txt);
    if (f.fixId && f.fixLabel) {
      const fixBtn = document.createElement('button');
      fixBtn.className = 'btn primary xs';
      fixBtn.textContent = f.fixLabel;
      fixBtn.addEventListener('click', () => void triggerDiagnosticFix(f.fixId!));
      row.append(fixBtn);
    }
    diagFindings.append(row);
  }
}

async function triggerDiagnosticFix(fixId: DiagnosticFixId): Promise<void> {
  const res = await api.runDiagnosticFix(fixId);
  if (fixId === 'clear_logs') {
    allLogs = [];
    renderFilteredLogs();
    logListMini.innerHTML = '';
  }
  if (fixId === 'use_ollama') {
    applyBrainUi(await api.getBrain());
  }
  setMascotMood(res.ok ? 'happy' : 'error', res.message, 2200);
  const next = await api.analyzeLogs();
  renderDiagnostics(next);
}

logSearchInput.addEventListener('input', renderFilteredLogs);
document.querySelectorAll<HTMLButtonElement>('#logFilterPills .fpill').forEach((btn) => {
  btn.addEventListener('click', () => {
    logLevelFilter = (btn.dataset.level as 'all' | 'cmd' | 'warn' | 'error') || 'all';
    document.querySelectorAll('#logFilterPills .fpill').forEach((b) => b.classList.toggle('active', b === btn));
    renderFilteredLogs();
  });
});

btnAnalyzeLogs.addEventListener('click', async () => {
  btnAnalyzeLogs.disabled = true;
  btnAnalyzeLogs.textContent = 'Analyzing…';
  setMascotMood('thinking', 'Analyzing logs & health…');
  try {
    const report = await api.analyzeLogs();
    renderDiagnostics(report);
    setMascotMood(
      report.overall === 'error' ? 'error' : 'happy',
      report.overall === 'error' ? 'Issues found — see fixes' : 'All key checks healthy!',
      2600,
    );
  } finally {
    btnAnalyzeLogs.disabled = false;
    btnAnalyzeLogs.textContent = 'Analyze Logs';
  }
});

btnExportDiag.addEventListener('click', async () => {
  btnExportDiag.disabled = true;
  try {
    await api.exportDiagnostics();
    setMascotMood('happy', 'Report copied to clipboard', 1800);
  } finally {
    btnExportDiag.disabled = false;
  }
});

function setState(next: SessionState): void {
  sessionState = next;
  api.setSessionState(next);

  const labelMap: Record<SessionState, string> = {
    idle: 'Idle',
    signing_in: 'Signing in…',
    connecting: 'Connecting…',
    active: 'Active',
    stopping: 'Stopping…',
    error: 'Error',
  };
  statePill.textContent = labelMap[next];
  statePill.className = `state-pill ${next}`;
  if (next === 'connecting' || next === 'signing_in') setMascotMood('thinking', labelMap[next]);
  else if (next === 'active') setMascotMood(muted ? 'muted' : 'listening', muted ? 'Mic muted' : 'Say "Hey Navi" or type');
  else if (next === 'error') setMascotMood('error', 'Something went wrong', 3000);
  else setMascotMood('idle', 'Move cursor · Speak or type naturally');

  const running = next === 'connecting' || next === 'active';
  btnStart.hidden = running;
  btnStop.hidden = !running;
  btnMute.disabled = !running || (currentMode !== 'local' && !micTrack);
  sourceSelect.disabled = running;
  chkInk.disabled = running;
}

function updateMuteUi(): void {
  api.setMuted(muted);
  btnMute.textContent = muted ? 'Muted — Click to Talk' : 'Mic ON';
  btnMute.classList.toggle('mic-muted', muted);
  btnMute.classList.toggle('mic-live', !muted && sessionState === 'active');
  if (micTrack) micTrack.enabled = !muted;
  if (sessionState === 'active') {
    setMascotMood(
      muted ? 'muted' : 'listening',
      muted ? 'Mic is muted — click button to unmute' : 'Listening for "Hello Navi" or commands',
    );
  }
}

function updateControlUi(enabled: boolean): void {
  chkControl.checked = enabled;
  stageModeBadge.textContent = enabled ? 'CONTROL MODE' : 'GUIDE MODE';
  stageModeBadge.classList.toggle('ctrl', enabled);
  safetyNotice.classList.toggle('warn', enabled);
  safetyNotice.innerHTML = enabled
    ? '<strong>Control Mode active:</strong> Navi can click, scroll, type, and run actions directly on your screen. Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> anytime to emergency-stop.'
    : '<strong>Guide Mode active:</strong> Navi sees, explains, and draws circles/highlights without clicking. Toggle <strong>Allow Control</strong> for hands-free actions. Emergency stop: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>';
}

function highlightPresetCard(provider: BrainProvider): void {
  document.querySelectorAll<HTMLButtonElement>('.pcard[data-provider]').forEach((c) => {
    c.classList.toggle('active', c.dataset.provider === provider);
  });
}

function applyBrainUi(cfg: BrainConfigInfo): void {
  currentBrainCfg = cfg;
  chkBrainEnabled.checked = cfg.enabled;
  chkBrainVision.checked = cfg.visionEnabled;
  chkVisionLive.checked = cfg.visionEnabled;
  brainProvider.value = cfg.provider;
  brainModel.value = cfg.model;
  brainBaseUrl.value = cfg.baseUrl;
  brainApiKey.value = '';
  brainApiKey.placeholder = cfg.hasApiKey
    ? 'Saved (encrypted) — paste to replace'
    : cfg.provider === 'ollama' || cfg.provider === 'omniroute'
      ? 'Not needed for local gateway'
      : 'Paste free API key (encrypted)';
  brainBadge.textContent = cfg.enabled
    ? `Brain: ${cfg.provider}${cfg.visionEnabled ? ' · Vision' : ''}`
    : 'Brain: Off';
  brainBadge.className = cfg.enabled ? 'chip-pill ok' : 'chip-pill';
  highlightPresetCard(cfg.provider);
}

async function refreshAuth(): Promise<void> {
  const status = await api.getAuthStatus();
  if (status.signedIn) {
    authBadge.textContent = status.accountId ? `Signed in · ${status.accountId.slice(0, 8)}…` : 'Signed in';
    authBadge.className = 'chip-pill ok';
    btnSignIn.hidden = true;
    btnSwitchAccount.hidden = false;
    btnSignOut.hidden = false;
  } else {
    authBadge.textContent = currentMode === 'local' ? 'Free · No sign-in' : 'Signed out';
    authBadge.className = currentMode === 'local' ? 'chip-pill ok' : 'chip-pill';
    btnSignIn.hidden = false;
    btnSwitchAccount.hidden = true;
    btnSignOut.hidden = true;
  }
}

async function refreshSources(): Promise<void> {
  sources = await api.listSources();
  const prev = sourceSelect.value;
  sourceSelect.innerHTML = '';
  for (const src of sources) {
    const opt = document.createElement('option');
    opt.value = src.id;
    opt.textContent = `${src.name} (${src.width}×${src.height})`;
    sourceSelect.append(opt);
  }
  if (prev && sources.some((s) => s.id === prev)) {
    sourceSelect.value = prev;
  }
  updatePreview();
}

function updatePreview(): void {
  const chosen = sources.find((s) => s.id === sourceSelect.value) ?? sources[0];
  if (!chosen) {
    sourcePreview.removeAttribute('src');
    sourceMeta.textContent = 'No display';
    return;
  }
  sourcePreview.src = chosen.thumbnailDataUrl;
  sourceMeta.textContent = `${chosen.width}×${chosen.height}`;
  api.pushPreview(chosen.thumbnailDataUrl);
}

function renderDevices(devices: ConnectedDevice[]): void {
  hubPhones.textContent = `${devices.length} phone(s) connected`;
  hubDevices.innerHTML = '';
  for (const d of devices) {
    const chip = document.createElement('span');
    chip.className = 'device-chip';
    chip.textContent = d.name;
    hubDevices.append(chip);
  }
  if (hubRunning && !tunnelRunning) {
    phoneBadge.textContent = devices.length > 0 ? `Phone (${devices.length})` : 'Phone ready';
    phoneBadge.className = devices.length > 0 ? 'chip-pill ok' : 'chip-pill';
  }
}

function updateHubUi(status: PhoneHubStatus): void {
  lastHubStatus = status;
  hubRunning = status.running;
  btnToggleHub.textContent = status.running ? 'Stop Hub' : 'Pair Phone';
  btnToggleHub.classList.toggle('stop', status.running);
  btnToggleHub.classList.toggle('primary', !status.running);
  btnRotateHub.hidden = !status.running;
  hubIdle.hidden = status.running;
  hubActive.hidden = !status.running;

  if (status.running) {
    if (status.qrDataUrl && !tunnelRunning) hubQr.src = status.qrDataUrl;
    if (!tunnelRunning) hubUrl.textContent = status.url ?? '—';
    hubPin.textContent = status.pin ?? '------';
    renderDevices(status.devices ?? []);
  } else {
    renderDevices([]);
    phoneBadge.textContent = 'Phone off';
    phoneBadge.className = 'chip-pill';
  }
}

function updateTunnelUi(info: TunnelStatusInfo): void {
  tunnelRunning = info.running && Boolean(info.url);
  btnToggleTunnel.textContent = tunnelRunning ? 'Stop HTTPS Tunnel' : 'Mobile Data (HTTPS)';
  btnToggleTunnel.classList.toggle('stop', tunnelRunning);
  btnToggleTunnel.classList.toggle('ghost', !tunnelRunning);
  if (tunnelRunning && info.url) {
    hubUrl.textContent = info.url;
    if (info.qrDataUrl) hubQr.src = info.qrDataUrl;
    phoneBadge.textContent = 'Online (HTTPS)';
    phoneBadge.className = 'chip-pill ok';
  } else if (lastHubStatus?.running) {
    hubUrl.textContent = lastHubStatus.url ?? '—';
    if (lastHubStatus.qrDataUrl) hubQr.src = lastHubStatus.qrDataUrl;
  }
}

function renderSkills(skills: NaviSkillInfo[]): void {
  skillCount.textContent = `${skills.length} task(s)`;
  skillList.innerHTML = '';
  for (const skill of skills) {
    const row = document.createElement('div');
    row.className = 'skill-item';
    const meta = document.createElement('div');
    const trig = document.createElement('div');
    trig.className = 'trigger';
    trig.textContent = `"${skill.trigger}"`;
    const steps = document.createElement('div');
    steps.className = 'steps';
    steps.textContent = skill.steps.join(' → ');
    meta.append(trig, steps);

    const actions = document.createElement('div');
    actions.className = 'skill-actions';
    const runBtn = document.createElement('button');
    runBtn.className = 'btn primary xs';
    runBtn.textContent = 'Run';
    runBtn.addEventListener('click', () => void api.runSkill(skill.trigger));
    const delBtn = document.createElement('button');
    delBtn.className = 'btn ghost xs';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => void api.deleteSkill(skill.id));
    actions.append(runBtn, delBtn);

    row.append(meta, actions);
    skillList.append(row);
  }
}

function attachVideoSeiTransform(
  sender: RTCRtpSender,
  getDims: () => { width: number; height: number },
): void {
  const encSender = sender as EncodedSenderLike;
  if (typeof encSender.createEncodedStreams !== 'function') return;
  let streams: ReturnType<NonNullable<EncodedSenderLike['createEncodedStreams']>>;
  try {
    streams = encSender.createEncodedStreams();
  } catch {
    return;
  }
  const transformer = new TransformStream<EncodedVideoChunkLike, EncodedVideoChunkLike>({
    transform(chunk, controller) {
      const nowMs = Date.now();
      const monoNs = BigInt(Math.floor(performance.now() * 1_000_000));
      const patched = injectSkydiveSei(new Uint8Array(chunk.data), nowMs, monoNs);
      if (patched) {
        chunk.data = patched.buffer.slice(patched.byteOffset, patched.byteOffset + patched.byteLength) as ArrayBuffer;
      }
      if (nowMs - lastFrameMetaAt >= 60) {
        lastFrameMetaAt = nowMs;
        const { width, height } = getDims();
        if (width > 0 && height > 0) {
          api.sendFrameMeta({
            frame_id: ++frameSeq,
            width,
            height,
            input_window: inputWindow,
            input_video_capture_ntp_ms: nowMs,
          });
        }
      }
      controller.enqueue(chunk);
    },
  });
  streams.readable.pipeThrough(transformer).pipeTo(streams.writable).catch(() => {});
}

function waitForIceGatheringComplete(peer: RTCPeerConnection, timeoutMs = 5000): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(done, timeoutMs);
    function done() {
      window.clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    }
    function onChange() {
      if (peer.iceGatheringState === 'complete') done();
    }
    peer.addEventListener('icegatheringstatechange', onChange);
  });
}

async function stopSession(reason?: string): Promise<void> {
  if (sessionTimer !== null) {
    window.clearTimeout(sessionTimer);
    sessionTimer = null;
  }
  if (pc || dc || screenStream || micStream) setState('stopping');
  try { dc?.close(); } catch {}
  dc = null;
  try { pc?.close(); } catch {}
  pc = null;
  tinyAsr.stop();
  screenStream?.getTracks().forEach((t) => t.stop());
  screenStream = null;
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  micTrack = null;
  remoteAudio.srcObject = null;
  await api.stopProtocol(reason);
  setState('idle');
}

async function startSession(): Promise<void> {
  const sourceId = sourceSelect.value;
  if (!sourceId) {
    api.log('warn', 'Select a display to share.');
    return;
  }
  const task = taskInput.value.trim();

  if (currentMode === 'local') {
    muted = chkMuted.checked;
    setState('connecting');
    await api.startLocal({ sourceId, task, muted });
    setState('active');
    updateMuteUi();
    await syncTinyAsrMic();
    return;
  }

  const auth = await api.getAuthStatus();
  if (!auth.signedIn) {
    api.log('warn', 'OpenAI Skydive mode requires sign-in. Stay in Navi Free Engine or click Skydive Sign-in.');
    return;
  }

  const voice = task === '';
  const ink = chkInk.checked;
  muted = chkMuted.checked;
  frameSeq = 0;
  lastFrameMetaAt = 0;
  inputWindow += 1;

  setState('connecting');
  try {
    screenStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth: 1280,
          maxHeight: 720,
          maxFrameRate: 15,
        },
      } as MediaTrackConstraints,
    });
    const videoTrack = screenStream.getVideoTracks()[0];
    if (!videoTrack) throw new Error('No desktop video track captured.');
    if (voice) {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      micTrack = micStream.getAudioTracks()[0] ?? null;
      if (micTrack) micTrack.enabled = !muted;
    }

    const peer = new RTCPeerConnection({
      bundlePolicy: 'max-bundle',
      iceServers: [],
      encodedInsertableStreams: true,
    } as RTCConfiguration);
    pc = peer;
    peer.ontrack = (event) => {
      if (event.track.kind === 'audio') {
        remoteAudio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        remoteAudio.play().catch(() => {});
      }
    };
    peer.onconnectionstatechange = () => {
      const state = peer.connectionState;
      if (state === 'disconnected') api.interruptProtocol();
      else if ((state === 'failed' || state === 'closed') && (sessionState === 'connecting' || sessionState === 'active')) {
        void stopSession(`WebRTC peer ${state}`);
      }
    };
    if (micTrack && micStream) peer.addTransceiver(micTrack, { direction: 'sendrecv', streams: [micStream] });
    else peer.addTransceiver('audio', { direction: 'sendonly' });

    const videoTransceiver = peer.addTransceiver(videoTrack, { direction: 'sendonly', streams: [screenStream] });
    const caps = RTCRtpSender.getCapabilities?.('video');
    const h264Codecs = caps?.codecs.filter((c) => c.mimeType.toLowerCase() === 'video/h264') ?? [];
    if (h264Codecs.length > 0 && typeof videoTransceiver.setCodecPreferences === 'function') {
      videoTransceiver.setCodecPreferences(h264Codecs);
    }
    const senderParams = videoTransceiver.sender.getParameters();
    if (!senderParams.encodings || senderParams.encodings.length === 0) senderParams.encodings = [{}];
    for (const enc of senderParams.encodings) enc.maxBitrate = 1_500_000;
    await videoTransceiver.sender.setParameters(senderParams).catch(() => {});
    attachVideoSeiTransform(videoTransceiver.sender, () => {
      const s = videoTrack.getSettings();
      return { width: s.width ?? 1280, height: s.height ?? 720 };
    });

    const channel = peer.createDataChannel('skydive', { negotiated: true, id: 0, ordered: true });
    dc = channel;
    channel.onmessage = (event) => {
      if (typeof event.data === 'string') api.sendDataChannelMessage(event.data);
    };

    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await waitForIceGatheringComplete(peer, 5000);
    const localSdp = peer.localDescription?.sdp;
    if (!localSdp) throw new Error('Failed to generate SDP offer.');

    const answer = await api.sendOffer({ sdp: localSdp, ink });
    await api.startProtocol({ sessionId: answer.sessionId, task, ink, sourceId });
    await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    updateMuteUi();
    sessionTimer = window.setTimeout(() => void stopSession('Max session duration (30m) reached'), 30 * 60_000);
  } catch (err) {
    api.log('error', 'Failed to start session', err instanceof Error ? err.message : String(err));
    await stopSession();
    setState('error');
  }
}

async function copyText(text: string, label: string): Promise<void> {
  if (!text || text === '—' || text === '------') return;
  try {
    await navigator.clipboard.writeText(text);
    api.log('info', `Copied ${label}`, text);
  } catch {
    api.log('warn', `Could not copy ${label}`);
  }
}

// Event listeners
btnSignIn.addEventListener('click', async () => {
  setState('signing_in');
  try { await api.signIn(false); await refreshAuth(); } finally { setState('idle'); }
});
btnSwitchAccount.addEventListener('click', async () => {
  setState('signing_in');
  try { await api.signIn(true); await refreshAuth(); } finally { setState('idle'); }
});
btnSignOut.addEventListener('click', async () => {
  await stopSession('Signed out');
  await api.signOut();
  await refreshAuth();
});
btnEmergencyKill.addEventListener('click', () => {
  void api.setControlEnabled(false);
  void stopSession('Emergency stop');
});
btnRefreshSources.addEventListener('click', () => void refreshSources());
btnClearDrawings.addEventListener('click', () => api.clearAnnotations());
modeSelect.addEventListener('change', async () => {
  currentMode = await api.setMode(modeSelect.value === 'skydive' ? 'skydive' : 'local');
  await refreshAuth();
});
voiceEngineSelect.addEventListener('change', async () => {
  const next = voiceEngineSelect.value === 'windows' ? 'windows' : 'tinyasr';
  const saved = await api.setVoiceSettings({ engine: next });
  voiceEngineMode = saved.engine;
  voiceEngineSelect.value = saved.engine;
  voiceLangSelect.hidden = saved.engine !== 'tinyasr';
  await syncTinyAsrMic();
});
voiceLangSelect.addEventListener('change', async () => {
  const next = voiceLangSelect.value as TinyAsrLang;
  const saved = await api.setVoiceSettings({ lang: next });
  voiceLang = saved.lang;
  await tinyAsr.setLanguage(saved.lang);
});

chkVoiceLock.addEventListener('change', async () => {
  if (!voiceprintProfile) return;
  voiceprintProfile = await api.saveVoiceprint({ ...voiceprintProfile, enabled: chkVoiceLock.checked });
  updateVoiceLockUi();
});
voiceLockSens.addEventListener('change', async () => {
  const threshold = Number(voiceLockSens.value) || DEFAULT_VOICE_THRESHOLD;
  if (!voiceprintProfile) return;
  voiceprintProfile = await api.saveVoiceprint({ ...voiceprintProfile, threshold });
  updateVoiceLockUi();
});
btnEnrollVoice.addEventListener('click', async () => {
  const wasRunning = tinyAsr.isRunning();
  if (wasRunning) tinyAsr.stop();
  btnEnrollVoice.disabled = true;
  btnEnrollVoice.textContent = 'Recording 4s…';
  updateVoiceLockUi('Speak naturally for 4 seconds (e.g. "Hello Navi, open YouTube and check my tasks")…');
  try {
    const pcm = await recordVoiceSample(4000);
    const res = extractVoiceprint(pcm);
    if (!res || res.voicedSec < MIN_ENROLL_VOICED_SEC) {
      updateVoiceLockUi('Too quiet or too short — speak clearly closer to the mic and try again.');
      return;
    }
    const threshold = Number(voiceLockSens.value) || voiceprintProfile?.threshold || DEFAULT_VOICE_THRESHOLD;
    const embedding = voiceprintProfile
      ? averageVoiceprints(voiceprintProfile.embedding, res.embedding, voiceprintProfile.samples)
      : res.embedding;
    const samples = (voiceprintProfile?.samples ?? 0) + 1;
    voiceprintProfile = await api.saveVoiceprint({
      enabled: true,
      ownerName: voiceprintProfile?.ownerName || 'My Voice',
      threshold,
      embedding,
      samples,
      enrolledAt: Date.now(),
    });
    updateVoiceLockUi(`Saved sample #${samples} (${res.voicedSec.toFixed(1)}s speech, ${res.quality} quality).`);
    setMascotMood('happy', 'Voiceprint enrolled!', 1800);
  } catch (err) {
    updateVoiceLockUi(`Could not record mic: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    btnEnrollVoice.disabled = false;
    btnEnrollVoice.textContent = voiceprintProfile ? 'Add sample (4s)' : 'Enroll (4s)';
    if (wasRunning) void syncTinyAsrMic();
  }
});
btnClearVoice.addEventListener('click', async () => {
  await api.clearVoiceprint();
  voiceprintProfile = null;
  btnEnrollVoice.textContent = 'Enroll (4s)';
  updateVoiceLockUi();
});
sourceSelect.addEventListener('change', updatePreview);

chkSpeak.addEventListener('change', () => void api.setSpeakEnabled(chkSpeak.checked));
chkControl.addEventListener('change', async () => updateControlUi(await api.setControlEnabled(chkControl.checked)));
chkVisionLive.addEventListener('change', async () => {
  if (!currentBrainCfg) return;
  const saved = await api.saveBrain({
    enabled: currentBrainCfg.enabled,
    provider: currentBrainCfg.provider,
    baseUrl: currentBrainCfg.baseUrl,
    model: currentBrainCfg.model,
    visionEnabled: chkVisionLive.checked,
  });
  applyBrainUi(saved);
});

btnStart.addEventListener('click', () => void startSession());
btnStop.addEventListener('click', () => void stopSession('Stopped by user'));
btnMute.addEventListener('click', async () => {
  muted = !muted;
  if (currentMode === 'local' && sessionState === 'active') {
    if (muted) {
      tinyAsr.stop();
      await api.stopVoice();
    } else if (voiceEngineMode === 'tinyasr' && tinyAsrAvailable) {
      await api.startVoice();
      await syncTinyAsrMic();
    } else {
      await api.startVoice();
    }
  }
  updateMuteUi();
});

const clearLogs = async () => {
  await api.clearLogs();
  allLogs = [];
  renderFilteredLogs();
  logListMini.innerHTML = '<div class="empty-state"><p>Ready for your next command.</p></div>';
};
btnClearLog.addEventListener('click', () => void clearLogs());
btnClearLogMini.addEventListener('click', () => void clearLogs());

btnToggleHub.addEventListener('click', async () => {
  try {
    updateHubUi(hubRunning ? await api.stopHub() : await api.startHub());
  } catch (err) {
    api.log('error', 'Phone Hub error', err instanceof Error ? err.message : String(err));
  }
});
btnRotateHub.addEventListener('click', async () => updateHubUi(await api.rotateHubPairing()));
btnToggleTunnel.addEventListener('click', async () => {
  btnToggleTunnel.disabled = true;
  btnToggleTunnel.textContent = tunnelRunning ? 'Stopping…' : 'Starting HTTPS…';
  try {
    const info = tunnelRunning ? await api.stopTunnel() : await api.startTunnel();
    updateHubUi(await api.getHubStatus());
    updateTunnelUi(info);
  } finally {
    btnToggleTunnel.disabled = false;
  }
});
btnCopyUrl.addEventListener('click', () => void copyText(hubUrl.textContent ?? '', 'Hub URL'));
btnCopyPin.addEventListener('click', () => void copyText(hubPin.textContent ?? '', 'Pairing PIN'));
btnCopyTunnel.addEventListener('click', () =>
  void copyText('cloudflared tunnel --url http://localhost:3780', 'tunnel command'),
);

// Brain preset cards
document.querySelectorAll<HTMLButtonElement>('.pcard[data-provider]').forEach((card) => {
  card.addEventListener('click', () => {
    const p = card.dataset.provider as BrainProvider;
    const preset = BRAIN_PRESETS[p];
    if (!preset) return;
    brainProvider.value = p;
    brainBaseUrl.value = preset.baseUrl;
    brainModel.value = preset.model;
    chkBrainVision.checked = preset.vision;
    highlightPresetCard(p);
  });
});

brainProvider.addEventListener('change', () => {
  const p = brainProvider.value as BrainProvider;
  const preset = BRAIN_PRESETS[p];
  if (preset) {
    brainBaseUrl.value = preset.baseUrl;
    brainModel.value = preset.model;
    chkBrainVision.checked = preset.vision;
    highlightPresetCard(p);
  }
});

btnSaveBrain.addEventListener('click', async () => {
  try {
    const saved = await api.saveBrain({
      enabled: chkBrainEnabled.checked,
      provider: brainProvider.value as BrainProvider,
      baseUrl: brainBaseUrl.value.trim(),
      model: brainModel.value.trim(),
      visionEnabled: chkBrainVision.checked,
      apiKey: brainApiKey.value.trim() || undefined,
    });
    applyBrainUi(saved);
    brainStatus.textContent = 'Saved ✓';
  } catch (err) {
    brainStatus.textContent = err instanceof Error ? err.message : String(err);
  }
});

btnTestBrain.addEventListener('click', async () => {
  brainStatus.textContent = 'Testing…';
  try {
    await api.saveBrain({
      enabled: chkBrainEnabled.checked,
      provider: brainProvider.value as BrainProvider,
      baseUrl: brainBaseUrl.value.trim(),
      model: brainModel.value.trim(),
      visionEnabled: chkBrainVision.checked,
      apiKey: brainApiKey.value.trim() || undefined,
    });
    const res = await api.testBrain();
    brainStatus.textContent = res.ok ? `Connected (${res.latencyMs ?? 0}ms)` : 'Failed — check Log';
    applyBrainUi(await api.getBrain());
  } catch (err) {
    brainStatus.textContent = err instanceof Error ? err.message : String(err);
  }
});

btnClearMemory.addEventListener('click', async () => {
  await api.clearBrainMemory();
  brainStatus.textContent = 'Memory cleared';
});

btnSaveSkill.addEventListener('click', async () => {
  const trigger = skillTrigger.value.trim();
  const steps = skillSteps.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!trigger || steps.length === 0) {
    api.log('warn', 'Enter a trigger phrase and at least one step.');
    return;
  }
  await api.saveSkill({ trigger, steps });
  skillTrigger.value = '';
  skillSteps.value = '';
});

async function submitFollowUp(): Promise<void> {
  const text = followUpInput.value.trim();
  if (!text) return;
  followUpInput.value = '';
  await api.sendFollowUp(text);
}
btnSendFollowUp.addEventListener('click', () => void submitFollowUp());
followUpInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void submitFollowUp();
});

// IPC events
api.onLog(appendLog);
api.onProtocolSend((raw) => { if (dc && dc.readyState === 'open') dc.send(raw); });
api.onProtocolReady(() => setState('active'));
api.onProtocolEnd((info) => {
  if (info.isError) api.log('error', info.message ?? 'Session ended with error');
  void stopSession();
});
api.onControlChanged(updateControlUi);
api.onEmergencyStop(() => void stopSession('Emergency stop'));
api.onRemoteStart((task) => {
  if (sessionState === 'idle' || sessionState === 'error') {
    taskInput.value = task;
    void startSession();
  }
});
api.onSetMuted((nextMuted) => {
  muted = nextMuted;
  void syncTinyAsrMic();
  updateMuteUi();
});
api.onSpeakChanged((enabled) => {
  chkSpeak.checked = enabled;
  if (!enabled) {
    tinyAsr.setPaused(false);
    setMascotMood('idle', 'Silent Mode — assistant audio muted', 2200);
  }
});
api.onSpeakActive((speaking) => {
  tinyAsr.setPaused(speaking);
});
api.onVoiceStatus(({ status, detail }) => {
  if (currentMode === 'local' && sessionState === 'active') {
    if (status === 'listening') setMascotMood('listening', detail || 'Listening (5s)…');
    else if (status === 'error') setMascotMood('error', detail || 'Voice error', 2800);
    else setMascotMood(muted ? 'muted' : 'idle', muted ? 'Mic is muted — click button to unmute' : (detail || 'Say "Hello Navi", "Hay Navi", or "Navi"'));
  }
});
api.onDevicesChanged(renderDevices);
api.onTunnelChanged(updateTunnelUi);
api.onSkillsChanged(renderSkills);
api.onOverlayToggleMute(() => {
  muted = !muted;
  if (currentMode === 'local' && sessionState === 'active') {
    if (muted) {
      tinyAsr.stop();
      void api.stopVoice();
    } else if (voiceEngineMode === 'tinyasr' && tinyAsrAvailable) {
      void api.startVoice().then(() => syncTinyAsrMic());
    } else {
      void api.startVoice();
    }
  }
  updateMuteUi();
});

// Bootstrap
void (async () => {
  currentMode = await api.getMode();
  modeSelect.value = currentMode;
  const [tinySt, vSettings, vp] = await Promise.all([
    api.getTinyAsrStatus(),
    api.getVoiceSettings(),
    api.getVoiceprint(),
  ]);
  voiceprintProfile = vp;
  if (voiceprintProfile) btnEnrollVoice.textContent = 'Add sample (4s)';
  updateVoiceLockUi();
  tinyAsrAvailable = tinySt.available;
  voiceEngineMode = vSettings.engine;
  voiceLang = vSettings.lang;
  voiceEngineSelect.value = voiceEngineMode;
  voiceLangSelect.value = voiceLang;
  voiceLangSelect.hidden = voiceEngineMode !== 'tinyasr';
  if (!tinyAsrAvailable) {
    const opt = voiceEngineSelect.querySelector<HTMLOptionElement>('option[value="tinyasr"]');
    if (opt) {
      opt.textContent = 'Voice: TinyASR (Not installed)';
      opt.disabled = true;
    }
  }
  await tinyAsr.setLanguage(voiceLang);
  await refreshAuth();
  await refreshSources();
  updateControlUi(await api.getControlEnabled());
  updateHubUi(await api.getHubStatus());
  updateTunnelUi(await api.getTunnelStatus());
  applyBrainUi(await api.getBrain());
  renderSkills(await api.listSkills());
  allLogs = await api.listLogs();
  renderFilteredLogs();
  setState('idle');

  // Auto-connect live local session on open so you can talk immediately without clicking Start
  if (currentMode === 'local' && sourceSelect.value) {
    void startSession().catch(() => {});
  }
  // Refresh Hub QR/PIN badge right after main process auto-starts WebSocket Hub
  window.setTimeout(() => {
    void api.getHubStatus().then(updateHubUi).catch(() => {});
  }, 600);
})();
