import { inferMoodFromText, NaviMascot } from './mascot.js';
import { TinyAsrClient, type TinyAsrLang } from './tinyasr.js';
import {
  averageVoiceprints,
  DEFAULT_VOICE_THRESHOLD,
  extractVoiceprint,
  MIN_ENROLL_VOICED_SEC,
  recordVoiceSample,
  type VoiceprintProfile,
} from './voiceprint.js';

interface LogEntry {
  id: number;
  ts: number;
  level: string;
  title: string;
  detail?: string;
}

interface NaviSkill {
  id: string;
  trigger: string;
  steps: string[];
  description?: string;
}

interface Snapshot {
  sessionState: string;
  muted: boolean;
  speakEnabled?: boolean;
  controlEnabled: boolean;
  signedIn: boolean;
  previewDataUrl: string | null;
  skills?: NaviSkill[];
  logs: LogEntry[];
}

const TOKEN_KEY = 'navi_phone_token';
const HUB_URL_KEY = 'navi_hub_url';
const NOTES_KEY = 'navi_mobile_notes';
const SPEAK_KEY = 'navi_mobile_speak';
const SETTINGS_KEY = 'navi_mobile_settings';

interface MobileSettings {
  liveTalk: boolean;
  wakeWord: boolean;
  bgMode: boolean;
  notifications: boolean;
  miniMascot: boolean;
  speak: boolean;
  voiceEngine: 'tinyasr' | 'browser';
  voiceLang: TinyAsrLang;
  miniRight?: number;
  miniBottom?: number;
}

function loadSettings(): MobileSettings {
  const defaults: MobileSettings = {
    liveTalk: false,
    wakeWord: false,
    bgMode: false,
    notifications: false,
    miniMascot: true,
    speak: localStorage.getItem(SPEAK_KEY) !== '0',
    voiceEngine: 'tinyasr',
    voiceLang: 'hi',
  };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<MobileSettings>;
    const validLangs: TinyAsrLang[] = ['hi', 'en-US', 'hi-Deva', 'mr', 'ur', 'auto'];
    return {
      liveTalk: Boolean(parsed.liveTalk),
      wakeWord: Boolean(parsed.wakeWord),
      bgMode: Boolean(parsed.bgMode),
      notifications: Boolean(parsed.notifications),
      miniMascot: typeof parsed.miniMascot === 'boolean' ? parsed.miniMascot : true,
      speak: typeof parsed.speak === 'boolean' ? parsed.speak : defaults.speak,
      voiceEngine: parsed.voiceEngine === 'browser' ? 'browser' : 'tinyasr',
      voiceLang: parsed.voiceLang && validLangs.includes(parsed.voiceLang) ? parsed.voiceLang : 'hi',
      miniRight: typeof parsed.miniRight === 'number' ? parsed.miniRight : undefined,
      miniBottom: typeof parsed.miniBottom === 'number' ? parsed.miniBottom : undefined,
    };
  } catch {
    return defaults;
  }
}

function saveSettings(): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    localStorage.setItem(SPEAK_KEY, settings.speak ? '1' : '0');
  } catch {
    // ignore quota errors
  }
}

const VOICEPRINT_KEY = 'navi_mobile_voiceprint';

function loadVoiceprint(): VoiceprintProfile | null {
  try {
    const raw = localStorage.getItem(VOICEPRINT_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as VoiceprintProfile;
    return Array.isArray(p?.embedding) && p.embedding.length >= 16 ? p : null;
  } catch {
    return null;
  }
}

function saveVoiceprint(p: VoiceprintProfile | null): void {
  voiceprintProfile = p;
  try {
    if (!p) localStorage.removeItem(VOICEPRINT_KEY);
    else localStorage.setItem(VOICEPRINT_KEY, JSON.stringify(p));
  } catch {}
}

const settings: MobileSettings = loadSettings();
let voiceprintProfile: VoiceprintProfile | null = loadVoiceprint();

const DEFAULT_PRESETS = [
  'hey navi',
  'ok navi',
  'hello navi',
  'help',
  'what time is it',
  'open youtube',
  'notes',
];

const SITE_SHORTCUTS: Record<string, string> = {
  youtube: 'https://www.youtube.com',
  github: 'https://github.com',
  gmail: 'https://mail.google.com',
  chatgpt: 'https://chatgpt.com',
  google: 'https://www.google.com',
  calendar: 'https://calendar.google.com',
  drive: 'https://drive.google.com',
  docs: 'https://docs.google.com',
  whatsapp: 'https://web.whatsapp.com',
  linkedin: 'https://www.linkedin.com',
  reddit: 'https://www.reddit.com',
};

const HELP_TEXT = [
  'hello / hi / time / date / help',
  'open <site|url> (youtube, github, gmail, chatgpt, google, https://...)',
  'search <query> | play <song/video>',
  'note <text> | notes | clear notes',
  'timer <N>s | <N>m',
  'Pair PC: tap "Pair PC" to connect live to Navi Desktop',
].join('\n');

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const orb = $('orb');
const btnThemeToggle = $<HTMLButtonElement>('btnThemeToggle');
const mobileMascot = new NaviMascot(orb, { trackPointer: true });

const SUN_ICON =
  '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
const MOON_ICON =
  '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const WAKE_ICON =
  '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h3m14 0h3M6.5 7.5a7.5 7.5 0 0 1 11 0M9 12a3 3 0 1 1 6 0"/></svg>';

function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.dataset.theme = theme;
  btnThemeToggle.innerHTML = theme === 'dark' ? SUN_ICON : MOON_ICON;
  btnThemeToggle.setAttribute(
    'aria-label',
    theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
  );
  try {
    window.localStorage.setItem('navi-theme', theme);
  } catch {}
}

// Keyboard-aware layout: hide floating mini mascot & keep focused field visible while typing
document.addEventListener('focusin', (e) => {
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
    document.body.classList.add('kb-open');
    window.setTimeout(() => {
      try {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch {}
    }, 180);
  }
});
document.addEventListener('focusout', () => {
  window.setTimeout(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || (active.tagName !== 'INPUT' && active.tagName !== 'TEXTAREA')) {
      document.body.classList.remove('kb-open');
    }
  }, 120);
});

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
  mobileMascot.setMood('happy', 1400, state.sessionState === 'active' ? 'listening' : 'idle');
});
const connText = $('connText');
const modeBadge = $('modeBadge');
const stateBadge = $('stateBadge');
const previewCard = $('previewCard');
const previewImg = $<HTMLImageElement>('previewImg');
const previewEmpty = $('previewEmpty');
const btnRefreshScreen = $<HTMLButtonElement>('btnRefreshScreen');
const desktopControlsCard = $('desktopControlsCard');
const skillsCard = $('skillsCard');
const skillChips = $('skillChips');
const pairCard = $('pairCard');
const hubUrlInput = $<HTMLInputElement>('hubUrlInput');
const pinInput = $<HTMLInputElement>('pinInput');
const btnPair = $<HTMLButtonElement>('btnPair');
const btnShowPair = $<HTMLButtonElement>('btnShowPair');
const btnClosePair = $<HTMLButtonElement>('btnClosePair');
const btnShowScan = $<HTMLButtonElement>('btnShowScan');
const btnCloseScan = $<HTMLButtonElement>('btnCloseScan');
const btnFlipCamera = $<HTMLButtonElement>('btnFlipCamera');
const btnSwitchToPin = $<HTMLButtonElement>('btnSwitchToPin');
const btnClearUrl = $<HTMLButtonElement>('btnClearUrl');
const btnShowSettings = $<HTMLButtonElement>('btnShowSettings');
const btnCloseSettings = $<HTMLButtonElement>('btnCloseSettings');
const settingsCard = $('settingsCard');
const wakeBadge = $('wakeBadge');
const wakeStatusText = $('wakeStatusText');
const bgStatusText = $('bgStatusText');
const notifStatusText = $('notifStatusText');
const chkLiveTalk = $<HTMLInputElement>('chkLiveTalk');
const chkWakeWord = $<HTMLInputElement>('chkWakeWord');
const chkBgMode = $<HTMLInputElement>('chkBgMode');
const chkNotifications = $<HTMLInputElement>('chkNotifications');
const chkMiniMascot = $<HTMLInputElement>('chkMiniMascot');
const chkSpeakReplies = $<HTMLInputElement>('chkSpeakReplies');
const selVoiceEngine = $<HTMLSelectElement>('selVoiceEngine');
const selVoiceLang = $<HTMLSelectElement>('selVoiceLang');
const tinyAsrStatusText = $('tinyAsrStatusText');
const chkVoiceLock = $<HTMLInputElement>('chkVoiceLock');
const selVoiceLockSens = $<HTMLSelectElement>('selVoiceLockSens');
const voiceLockStatusText = $('voiceLockStatusText');
const btnEnrollVoice = $<HTMLButtonElement>('btnEnrollVoice');
const btnClearVoice = $<HTMLButtonElement>('btnClearVoice');
const btnPermMic = $<HTMLButtonElement>('btnPermMic');
const btnPermCam = $<HTMLButtonElement>('btnPermCam');
const permMicState = $('permMicState');
const permCamState = $('permCamState');
const miniMascotDock = $('miniMascotDock');
const miniDrawer = $('miniDrawer');
const miniFab = $<HTMLButtonElement>('miniFab');
const miniMascotSlot = $('miniMascotSlot');
const miniWakeDot = $('miniWakeDot');
const miniStatusLabel = $('miniStatusLabel');
const btnMiniClose = $<HTMLButtonElement>('btnMiniClose');
const miniBtnMic = $<HTMLButtonElement>('miniBtnMic');
const miniBtnWake = $<HTMLButtonElement>('miniBtnWake');
const miniBtnTime = $<HTMLButtonElement>('miniBtnTime');
const miniBtnBattery = $<HTMLButtonElement>('miniBtnBattery');
const miniBtnNotes = $<HTMLButtonElement>('miniBtnNotes');
const miniBtnYoutube = $<HTMLButtonElement>('miniBtnYoutube');
const miniBtnScan = $<HTMLButtonElement>('miniBtnScan');
const miniBtnSettings = $<HTMLButtonElement>('miniBtnSettings');
const scanCard = $('scanCard');
const scanVideo = $<HTMLVideoElement>('scanVideo');
const scanCanvas = $<HTMLCanvasElement>('scanCanvas');
const scanOverlayMsg = $('scanOverlayMsg');
const scanHint = $('scanHint');
const scanError = $('scanError');
const scanFileInput = $<HTMLInputElement>('scanFileInput');
const pairError = $('pairError');
const btnStart = $<HTMLButtonElement>('btnStart');
const btnMute = $<HTMLButtonElement>('btnMute');
const btnToggleCtrl = $<HTMLButtonElement>('btnToggleCtrl');
const btnStop = $<HTMLButtonElement>('btnStop');
const btnUnpair = $<HTMLButtonElement>('btnUnpair');
const btnToggleSpeak = $<HTMLButtonElement>('btnToggleSpeak');
const btnInstallApp = $<HTMLButtonElement>('btnInstallApp');
const btnClearLog = $<HTMLButtonElement>('btnClearLog');
const cmdInput = $<HTMLInputElement>('cmdInput');
const btnVoice = $<HTMLButtonElement>('btnVoice');
const btnSend = $<HTMLButtonElement>('btnSend');
const presetChips = $('presetChips');
const logList = $('logList');

let token = '';
let hubBase = '';
let ws: WebSocket | null = null;
let localLogSeq = 0;
let speakEnabled = settings.speak;
let state: Snapshot = {
  sessionState: 'ready',
  muted: false,
  controlEnabled: false,
  signedIn: false,
  previewDataUrl: null,
  logs: [],
};
let reconnectTimer: number | null = null;
let heartbeatTimer: number | null = null;
let reconnectAttempts = 0;
let lastConnFailAt = 0;
const miniMascot = new NaviMascot(miniMascotSlot, { trackPointer: true });

function setAllMoods(mood: Parameters<NaviMascot['setMood']>[0], revertAfterMs?: number, fallback: Parameters<NaviMascot['setMood']>[0] = 'idle'): void {
  mobileMascot.setMood(mood, revertAfterMs, fallback);
  miniMascot.setMood(mood, revertAfterMs, fallback);
}

function isSameOriginHub(): boolean {
  const host = window.location.hostname;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
  );
}

function effectiveHubBase(): string {
  if (hubBase) return hubBase.replace(/\/+$/, '');
  return isSameOriginHub() ? window.location.origin : '';
}

function isConnectedToDesktop(): boolean {
  return Boolean(ws && ws.readyState === WebSocket.OPEN);
}

function speak(text: string): void {
  if (!speakEnabled || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text.replace(/\s+/g, ' ').slice(0, 260));
    utter.rate = 1.02;
    utter.onstart = () => {
      ttsSpeaking = true;
      mobileTinyAsr?.setPaused(true);
      setAllMoods('speaking');
    };
    utter.onend = () => {
      ttsSpeaking = false;
      mobileTinyAsr?.setPaused(false);
      setAllMoods(settings.wakeWord || state.sessionState === 'active' ? 'listening' : 'idle');
    };
    utter.onerror = () => {
      ttsSpeaking = false;
      mobileTinyAsr?.setPaused(false);
    };
    window.speechSynthesis.speak(utter);
  } catch {
    ttsSpeaking = false;
  }
}

function updateSpeakButton(): void {
  btnToggleSpeak.textContent = speakEnabled ? 'Sound: ON' : 'Sound: MUTED';
  btnToggleSpeak.classList.toggle('danger', !speakEnabled);
}

function renderPresets(): void {
  presetChips.innerHTML = '';
  for (const label of DEFAULT_PRESETS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = label;
    chip.addEventListener('click', () => {
      void sendCommand({ text: label });
    });
    presetChips.append(chip);
  }
}

function renderLogs(logs: LogEntry[]): void {
  logList.innerHTML = '';
  if (!logs.length) {
    logList.innerHTML = '<div class="empty-state">Ready. Say "Hello Navi" or tap a quick command.</div>';
    return;
  }
  for (const entry of logs.slice(-80)) {
    appendLogRow(entry);
  }
}

function appendLogRow(entry: LogEntry): void {
  const placeholder = logList.querySelector('.center, .empty-state');
  if (placeholder) placeholder.remove();
  const inferredMood = inferMoodFromText(`${entry.title} ${entry.detail ?? ''}`, entry.level);
  setAllMoods(
    inferredMood,
    entry.level === 'error' ? 2400 : 1600,
    settings.wakeWord || state.sessionState === 'active' ? 'listening' : 'idle',
  );

  const row = document.createElement('div');
  row.className = `log-row ${entry.level}`;
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = `${entry.title} · ${new Date(entry.ts).toLocaleTimeString()}`;
  row.append(t);
  if (entry.detail) {
    const d = document.createElement('div');
    d.className = 'd';
    d.textContent = entry.detail;
    row.append(d);
  }
  logList.append(row);
  while (logList.children.length > 80) {
    logList.firstElementChild?.remove();
  }
  logList.scrollTop = logList.scrollHeight;
}

function localLog(level: string, title: string, detail?: string): void {
  appendLogRow({ id: ++localLogSeq, ts: Date.now(), level, title, detail });
}

function setDesktopModeUi(connected: boolean): void {
  previewCard.hidden = !connected;
  desktopControlsCard.hidden = !connected;
  btnUnpair.hidden = !connected;
  btnShowPair.hidden = connected;
  btnShowScan.hidden = connected;
  if (connected) {
    pairCard.hidden = true;
    stopQrScanner();
  }
  if (!connected) {
    skillsCard.hidden = true;
    connText.textContent = 'Mobile Assistant (Standalone)';
    modeBadge.textContent = 'MOBILE';
    modeBadge.className = 'pill';
    stateBadge.textContent = 'Ready';
    stateBadge.className = 'pill active';
  }
}

function renderSkills(skills: NaviSkill[]): void {
  skillChips.innerHTML = '';
  if (!skills.length) {
    skillsCard.hidden = true;
    return;
  }
  skillsCard.hidden = !isConnectedToDesktop();
  for (const s of skills) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = s.trigger;
    chip.title = s.steps.join(' → ');
    chip.addEventListener('click', () => void sendCommand({ text: s.trigger }));
    skillChips.append(chip);
  }
}

function applyState(next: Partial<Snapshot>): void {
  state = { ...state, ...next };
  if (typeof next.speakEnabled === 'boolean' && next.speakEnabled !== speakEnabled) {
    speakEnabled = next.speakEnabled;
    settings.speak = speakEnabled;
    chkSpeakReplies.checked = speakEnabled;
    if (!speakEnabled && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    saveSettings();
    updateSpeakButton();
  }
  stateBadge.textContent = state.sessionState;
  stateBadge.className = `pill ${state.sessionState === 'active' ? 'active' : state.sessionState === 'connecting' ? 'warn' : ''}`;
  if (state.sessionState === 'connecting') mobileMascot.setMood('thinking');
  else if (state.sessionState === 'active') mobileMascot.setMood(state.muted ? 'muted' : 'listening');
  else mobileMascot.setMood('idle');

  modeBadge.textContent = state.controlEnabled ? 'CTRL' : 'RO';
  modeBadge.className = `pill ${state.controlEnabled ? 'warn' : ''}`;

  btnMute.textContent = state.muted ? 'Unmute' : 'Mute';
  btnToggleCtrl.textContent = state.controlEnabled ? 'Lock (RO)' : 'Enable Ctrl';

  if (state.previewDataUrl) {
    previewImg.src = state.previewDataUrl;
    previewImg.hidden = false;
    previewEmpty.hidden = true;
  }
  if (next.skills) {
    renderSkills(next.skills);
  }
  if (next.logs) {
    renderLogs(next.logs);
  }
}

function readNotes(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveNotes(notes: string[]): void {
  localStorage.setItem(NOTES_KEY, JSON.stringify(notes.slice(-100)));
}

function runStandaloneCommand(rawText: string): void {
  const cleanedRaw = rawText.trim().replace(/[.!?]+$/, '').trim();
  const cleanedLower = cleanedRaw.toLowerCase();

  // Standalone wake-word replies ("navi", "hay navi", "hey navi", "ok navi", "hello navi", etc.)
  if (
    /^(?:(?:hey|hay|hi|hello|helo|hlo|ok|okay|yo|listen|wake\s+up|good\s+(?:morning|afternoon|evening))\s+)?navi$/.test(
      cleanedLower,
    ) ||
    /^are\s+you\s+there(?:\s+navi)?$/.test(cleanedLower)
  ) {
    localLog('info', `[You] ${cleanedRaw}`);
    const msg = "Yes, I'm listening! What can I do for you?";
    localLog('info', 'Navi', msg);
    speak(msg);
    mobileMascot.setMood('happy', 1400, 'idle');
    return;
  }

  const text = cleanedRaw
    .replace(
      /^(?:(?:hey|hay|ok|okay|hello|hi|helo|hlo|yo|listen|wake\s+up|good\s+(?:morning|afternoon|evening))\s+)?navi[,:\s]+/i,
      '',
    )
    .replace(/\s+(?:please|for me)[.!?]*$/i, '')
    .trim();
  if (!text) return;
  const lower = text.toLowerCase();

  localLog('info', `[You] ${text}`);
  mobileMascot.setMood(inferMoodFromText(text), 1800, state.sessionState === 'active' ? 'listening' : 'idle');

  const reply = (msg: string, shouldSpeak = true) => {
    localLog('info', 'Navi', msg);
    if (shouldSpeak) speak(msg);
  };

  if (/^(hi|hello|hey|yo|good morning|good afternoon|good evening|hlo|helo)[!.\s]*$/.test(lower)) {
    return reply('Hi! I am Navi on your phone. Say "open youtube", "what time is it", "note ...", or "help".');
  }
  if (/how are you/.test(lower)) {
    return reply("I'm ready to help! What can I do for you?");
  }
  if (/who are you|what is your name/.test(lower)) {
    return reply('I am Navi, your open-source assistant for desktop and phone.');
  }
  if (/thank(s| you)/.test(lower)) {
    return reply("You're welcome!");
  }
  if (/what(?:'s| is)?(?: the)? time|current time|^time$/.test(lower)) {
    return reply(`It is ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
  }
  if (/what(?:'s| is)?(?: the)? (?:date|day)|today(?:'s)? date|^date$/.test(lower)) {
    return reply(`Today is ${new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}.`);
  }
  if (lower === 'help' || lower === '?' || lower === 'commands') {
    return reply(HELP_TEXT, false);
  }
  if (lower === 'status') {
    return reply('Running in standalone Mobile mode. Tap "Pair PC" to connect to Navi Desktop.');
  }
  if (lower === 'notes' || lower === 'list notes') {
    const notes = readNotes();
    const msg = notes.length ? notes.map((n, i) => `${i + 1}. ${n}`).join('\n') : 'No saved notes yet.';
    return reply(msg, notes.length === 0);
  }
  if (lower === 'clear notes') {
    saveNotes([]);
    return reply('Cleared all saved notes.');
  }
  const noteMatch = /^(?:note|remember|save note)\s+(.+)$/i.exec(text);
  if (noteMatch) {
    const notes = readNotes();
    notes.push(noteMatch[1].trim());
    saveNotes(notes);
    return reply(`Saved note #${notes.length}: ${noteMatch[1].trim()}`);
  }
  const timerMatch = /^(?:set\s+(?:a\s+)?)?timer\s+(?:for\s+)?(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes)?$/i.exec(text);
  if (timerMatch) {
    const amount = Number(timerMatch[1]);
    const isMin = (timerMatch[2] ?? 's').toLowerCase().startsWith('m');
    const ms = Math.min(amount * (isMin ? 60_000 : 1000), 6 * 60 * 60_000);
    const label = `${amount} ${isMin ? (amount === 1 ? 'minute' : 'minutes') : amount === 1 ? 'second' : 'seconds'}`;
    window.setTimeout(() => {
      localLog('warn', 'Navi Timer', `Your ${label} timer is finished!`);
      speak(`Your ${label} timer is finished!`);
    }, ms);
    return reply(`Timer set for ${label}.`);
  }
  const playMatch = /^play\s+(.+)$/i.exec(text);
  if (playMatch) {
    const q = playMatch[1].trim();
    window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, '_blank', 'noopener');
    return reply(`Searching YouTube for ${q}.`);
  }
  const searchMatch = /^(?:search|google|find)\s+(?:for\s+)?(.+)$/i.exec(text);
  if (searchMatch) {
    const q = searchMatch[1].trim();
    window.open(`https://www.google.com/search?q=${encodeURIComponent(q)}`, '_blank', 'noopener');
    return reply(`Searching Google for ${q}.`);
  }
  const openMatch = /^(?:open|launch|go to)\s+(.+)$/i.exec(text);
  if (openMatch) {
    const target = openMatch[1].trim();
    const key = target.toLowerCase();
    if (/^https?:\/\//i.test(target)) {
      window.open(target, '_blank', 'noopener');
      return reply(`Opening ${target}`);
    }
    if (key in SITE_SHORTCUTS) {
      window.open(SITE_SHORTCUTS[key], '_blank', 'noopener');
      return reply(`Opening ${key}.`);
    }
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(target)) {
      window.open(`https://${target}`, '_blank', 'noopener');
      return reply(`Opening ${target}`);
    }
    return reply(`I couldn't open "${target}" on mobile. Tap "Pair PC" to open desktop apps and folders.`);
  }

  return reply(`I heard "${text}". Type "help" for mobile commands, or tap "Pair PC" to command your desktop.`);
}

function clearPairing(message?: string): void {
  token = '';
  reconnectAttempts = 0;
  localStorage.removeItem(TOKEN_KEY);
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  ws?.close();
  ws = null;
  setDesktopModeUi(false);
  if (message) {
    pairError.textContent = message;
    pairError.hidden = false;
    pairCard.hidden = false;
  }
}

function connectWs(): void {
  const base = effectiveHubBase();
  if (!token || !base) {
    setDesktopModeUi(false);
    return;
  }
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  let socket: WebSocket;
  try {
    socket = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(token)}`);
  } catch (err) {
    pairError.textContent = `Could not connect: ${String(err)}`;
    pairError.hidden = false;
    setDesktopModeUi(false);
    return;
  }
  ws = socket;

  socket.onopen = () => {
    reconnectAttempts = 0;
    if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
    heartbeatTimer = window.setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // ignore
        }
      }
    }, 15_000);
    connText.textContent = base.startsWith('https://')
      ? 'Connected to Desktop (HTTPS)'
      : 'Connected to Desktop (LAN)';
    setDesktopModeUi(true);
    pairError.hidden = true;
    const ua = navigator.userAgent;
    const label = /iphone/i.test(ua)
      ? 'iPhone'
      : /ipad/i.test(ua)
        ? 'iPad'
        : /android/i.test(ua)
          ? 'Android App'
          : 'Mobile Browser';
    socket.send(JSON.stringify({ type: 'hello', name: label }));
  };

  socket.onmessage = (event) => {
    try {
      const msg = JSON.parse(String(event.data));
      if (msg.type === 'pong') return;
      if (msg.type === 'snapshot') applyState(msg.data);
      else if (msg.type === 'state') applyState(msg.data);
      else if (msg.type === 'skills' && Array.isArray(msg.data)) renderSkills(msg.data);
      else if (msg.type === 'log') appendLogRow(msg.data);
      else if (msg.type === 'preview' && msg.dataUrl) applyState({ previewDataUrl: msg.dataUrl });
      else if (msg.type === 'hearing' && typeof msg.text === 'string') {
        connText.textContent = `Hearing: ${msg.text.slice(0, 42)}`;
        setAllMoods('listening');
      } else if (msg.type === 'thinking') {
        if (msg.active) {
          connText.textContent = msg.label || 'Thinking…';
          setAllMoods('thinking');
        }
      } else if (msg.type === 'reply' && typeof msg.text === 'string') {
        connText.textContent = 'Connected to Desktop';
        speak(msg.text);
        setAllMoods('speaking', 2600, settings.liveTalk || settings.wakeWord ? 'listening' : 'idle');
      }
    } catch {
      // ignore malformed messages
    }
  };

  socket.onerror = () => {
    if (!isConnectedToDesktop()) {
      const now = Date.now();
      const staleTunnel = /trycloudflare\.com/i.test(base);
      connText.textContent = staleTunnel
        ? 'Tunnel expired — tap Pair PC or Scan QR'
        : `Could not reach ${base}`;
      // Deduplicate repeated error spam
      if (now - lastConnFailAt > 15_000) {
        lastConnFailAt = now;
        localLog(
          'warn',
          staleTunnel ? 'Tunnel URL expired' : 'Connection failed',
          staleTunnel
            ? `Tap Pair PC → Clear URL, then click Mobile Data (HTTPS) on Navi Desktop for a new link.`
            : `Check that Navi Desktop is open and reachable at ${base}`,
        );
      }
    }
  };

  socket.onclose = (event) => {
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (event.code === 4001 || event.code === 1008) {
      clearPairing('Pairing expired or rotated. Re-scan QR code from Navi Desktop.');
      return;
    }
    setDesktopModeUi(false);
    if (token && effectiveHubBase()) {
      reconnectAttempts += 1;
      if (reconnectAttempts > 3) {
        connText.textContent = 'Desktop offline — tap Pair PC or Scan QR';
        return;
      }
      const delayMs = Math.min(20_000, 3500 * Math.pow(2, reconnectAttempts - 1));
      connText.textContent = `Reconnecting (${reconnectAttempts}/3)…`;
      reconnectTimer = window.setTimeout(connectWs, delayMs);
    }
  };
}

async function sendCommand(payload: { text?: string; action?: string }): Promise<void> {
  if (isConnectedToDesktop()) {
    ws!.send(JSON.stringify({ type: 'command', ...payload }));
    return;
  }
  if (payload.text) {
    runStandaloneCommand(payload.text);
  }
}

async function pairWithPin(): Promise<void> {
  pairError.hidden = true;
  const enteredUrl = hubUrlInput.value.trim().replace(/\/+$/, '');
  const base = enteredUrl || effectiveHubBase();
  if (!base) {
    pairError.textContent = 'Enter your Navi Desktop Hub URL first.';
    pairError.hidden = false;
    return;
  }
  if (window.location.protocol === 'https:' && /^http:/i.test(base)) {
    pairError.textContent =
      'Browsers block http:// connections from an https:// page. Open the http:// URL directly on Wi-Fi, or use an https:// tunnel URL.';
    pairError.hidden = false;
    return;
  }
  const pin = pinInput.value.trim();
  if (pin.length !== 6) {
    pairError.textContent = 'Enter the 6-digit PIN shown on Navi Desktop.';
    pairError.hidden = false;
    return;
  }
  btnPair.disabled = true;
  btnPair.setAttribute('aria-busy', 'true');
  btnPair.textContent = 'Pairing…';
  try {
    const res = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const data = (await res.json()) as { token?: string; error?: string };
    if (!res.ok || !data.token) {
      pairError.textContent = data.error ?? 'Pairing failed.';
      pairError.hidden = false;
      return;
    }
    hubBase = base;
    token = data.token;
    localStorage.setItem(HUB_URL_KEY, hubBase);
    localStorage.setItem(TOKEN_KEY, token);
    pinInput.value = '';
    connectWs();
  } catch {
    pairError.textContent = `Could not reach ${base}. Check same Wi-Fi or URL.`;
    pairError.hidden = false;
  } finally {
    btnPair.disabled = false;
    btnPair.removeAttribute('aria-busy');
    btnPair.textContent = 'Pair';
  }
}

function setupVoiceButton(): void {
  const w = window as unknown as {
    SpeechRecognition?: new () => {
      lang: string;
      interimResults: boolean;
      onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onend: (() => void) | null;
      onerror: (() => void) | null;
      start(): void;
      stop(): void;
    };
    webkitSpeechRecognition?: new () => {
      lang: string;
      interimResults: boolean;
      onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onend: (() => void) | null;
      onerror: (() => void) | null;
      start(): void;
      stop(): void;
    };
  };
  const Rec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Rec) {
    btnVoice.hidden = true;
    return;
  }
  let listening = false;
  let rec: InstanceType<typeof Rec> | null = null;

  btnVoice.addEventListener('click', () => {
    if (listening && rec) {
      rec.stop();
      return;
    }
    rec = new Rec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    listening = true;
    btnVoice.classList.add('listening');
    btnVoice.setAttribute('aria-label', 'Listening — tap to stop');
    btnVoice.title = 'Listening…';
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        void sendCommand({ text: transcript });
      }
    };
    rec.onerror = () => {};
    rec.onend = () => {
      listening = false;
      btnVoice.classList.remove('listening');
      btnVoice.setAttribute('aria-label', 'Voice command');
      btnVoice.title = 'Speak command';
    };
    rec.start();
  });
}

btnShowPair.addEventListener('click', () => {
  stopQrScanner();
  pairCard.hidden = false;
  hubUrlInput.value = effectiveHubBase();
});
btnClosePair.addEventListener('click', () => {
  pairCard.hidden = true;
});

// Direct Camera QR Scanner (BarcodeDetector + jsQR fallback + photo upload)
let scanStream: MediaStream | null = null;
let scanRafId: number | null = null;
let scanFacingMode: 'environment' | 'user' = 'environment';

function stopQrScanner(): void {
  if (scanRafId !== null) {
    window.cancelAnimationFrame(scanRafId);
    scanRafId = null;
  }
  scanStream?.getTracks().forEach((t) => t.stop());
  scanStream = null;
  scanVideo.srcObject = null;
  scanOverlayMsg.hidden = true;
  scanCard.hidden = true;
}

function handleScannedQrText(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;

  try {
    const parsed = new URL(value);
    const hashParams = new URLSearchParams(parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash);
    const qrToken = hashParams.get('pair') ?? parsed.searchParams.get('pair') ?? parsed.searchParams.get('token');
    const qrHub = hashParams.get('hub') ?? parsed.searchParams.get('hub') ?? parsed.origin;

    if (!qrToken) {
      scanError.textContent = 'QR code does not contain a Navi pairing token.';
      scanError.hidden = false;
      return false;
    }

    if (window.location.protocol === 'https:' && /^http:/i.test(qrHub)) {
      scanError.textContent =
        'This QR uses http:// (LAN). Tap "Mobile Data (HTTPS)" in Navi Desktop first, or open the http:// URL directly on Wi-Fi.';
      scanError.hidden = false;
      return false;
    }

    hubBase = qrHub.replace(/\/+$/, '');
    token = qrToken;
    localStorage.setItem(HUB_URL_KEY, hubBase);
    localStorage.setItem(TOKEN_KEY, token);
    hubUrlInput.value = hubBase;

    stopQrScanner();
    localLog('info', 'QR code scanned', `Connecting to ${hubBase}…`);
    connectWs();
    return true;
  } catch {
    scanError.textContent = 'Invalid QR code format. Scan the QR shown on Navi Desktop.';
    scanError.hidden = false;
    return false;
  }
}

function decodeCanvasWithJsQr(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const fn = (window as unknown as {
    jsQR?: (
      data: Uint8ClampedArray,
      width: number,
      height: number,
      options?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' },
    ) => { data: string } | null;
  }).jsQR;
  if (typeof fn !== 'function') return null;
  const result = fn(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'attemptBoth' });
  return result?.data ?? null;
}

function drawScaled(
  source: HTMLVideoElement | HTMLImageElement | ImageBitmap,
  srcW: number,
  srcH: number,
  maxSide: number,
): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH, 1));
  scanCanvas.width = Math.max(1, Math.round(srcW * scale));
  scanCanvas.height = Math.max(1, Math.round(srcH * scale));
  const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
  if (ctx) ctx.drawImage(source, 0, 0, scanCanvas.width, scanCanvas.height);
  return scanCanvas;
}

async function startQrScanner(): Promise<void> {
  if (scanStream) {
    scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
  }
  if (scanRafId !== null) {
    window.cancelAnimationFrame(scanRafId);
    scanRafId = null;
  }
  pairCard.hidden = true;
  settingsCard.hidden = true;
  scanError.hidden = true;
  scanOverlayMsg.textContent = 'Starting camera…';
  scanOverlayMsg.hidden = false;
  scanHint.textContent = 'Point your camera at the QR code shown on Navi Desktop.';
  scanCard.hidden = false;

  // Set DOM properties directly (required on Android WebView/Capacitor for reliable video frames)
  scanVideo.autoplay = true;
  scanVideo.muted = true;
  scanVideo.playsInline = true;
  scanVideo.setAttribute('autoplay', '');
  scanVideo.setAttribute('muted', '');
  scanVideo.setAttribute('playsinline', '');
  scanVideo.setAttribute('webkit-playsinline', '');

  const isSecure = window.isSecureContext || window.location.hostname === 'localhost';
  if (!isSecure) {
    scanOverlayMsg.hidden = true;
    scanError.textContent =
      'Live camera requires HTTPS. Tap "Scan from Photo" below (works on HTTP), or open Navi via https://navi-iota-umber.vercel.app.';
    scanError.hidden = false;
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    scanOverlayMsg.hidden = true;
    scanError.textContent = 'Live camera unavailable here. Tap "Scan from Photo" or "Use PIN instead".';
    scanError.hidden = false;
    return;
  }

  try {
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: scanFacingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
    } catch {
      // Fallback for WebViews that reject strict facingMode constraints
      scanStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
    scanVideo.srcObject = scanStream;
    await new Promise<void>((resolve) => {
      if (scanVideo.readyState >= 1) return resolve();
      const done = () => {
        scanVideo.removeEventListener('loadedmetadata', done);
        resolve();
      };
      scanVideo.addEventListener('loadedmetadata', done);
      window.setTimeout(resolve, 1200);
    });
    await scanVideo.play().catch(() => {});
    // Confirm actual non-black frames are arriving
    window.setTimeout(() => {
      if (scanStream && !scanCard.hidden && scanVideo.videoWidth === 0) {
        scanOverlayMsg.textContent = 'No video frame yet — tap Flip or Scan from Photo';
        scanOverlayMsg.hidden = false;
      } else {
        scanOverlayMsg.hidden = true;
      }
    }, 1100);
  } catch (err) {
    scanOverlayMsg.hidden = true;
    scanError.textContent = `Camera permission denied or unavailable (${err instanceof Error ? err.message : String(err)}). Try "Scan from Photo".`;
    scanError.hidden = false;
    return;
  }

  const BarcodeDetectorCtor = (window as unknown as {
    BarcodeDetector?: new (opts: { formats: string[] }) => {
      detect: (source: HTMLVideoElement | HTMLCanvasElement) => Promise<Array<{ rawValue: string }>>;
    };
  }).BarcodeDetector;
  const detector = BarcodeDetectorCtor ? new BarcodeDetectorCtor({ formats: ['qr_code'] }) : null;
  let lastDecodeAt = 0;

  const tick = async () => {
    if (!scanStream || scanCard.hidden) return;
    const now = performance.now();
    if (scanVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && now - lastDecodeAt >= 120) {
      lastDecodeAt = now;
      let decoded: string | null = null;
      if (detector) {
        try {
          const hits = await detector.detect(scanVideo);
          if (hits[0]?.rawValue) decoded = hits[0].rawValue;
        } catch {
          // fall through to jsQR
        }
      }
      if (!decoded) {
        // Downscale to <=640px for instant jsQR decoding even on 4K phone cameras
        drawScaled(scanVideo, scanVideo.videoWidth, scanVideo.videoHeight, 640);
        decoded = decodeCanvasWithJsQr(scanCanvas);
      }
      if (decoded && handleScannedQrText(decoded)) return;
    }
    scanRafId = window.requestAnimationFrame(() => void tick());
  };

  scanRafId = window.requestAnimationFrame(() => void tick());
}

btnShowScan.addEventListener('click', () => void startQrScanner());
btnCloseScan.addEventListener('click', stopQrScanner);
btnFlipCamera.addEventListener('click', () => {
  scanFacingMode = scanFacingMode === 'environment' ? 'user' : 'environment';
  void startQrScanner();
});
btnClearUrl.addEventListener('click', () => {
  hubBase = '';
  token = '';
  reconnectAttempts = 0;
  localStorage.removeItem(HUB_URL_KEY);
  localStorage.removeItem(TOKEN_KEY);
  hubUrlInput.value = '';
  pairError.hidden = true;
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  ws?.close();
  ws = null;
  setDesktopModeUi(false);
  connText.textContent = 'Mobile Assistant Ready';
  localLog('info', 'Cleared saved desktop URL');
});
btnSwitchToPin.addEventListener('click', () => {
  stopQrScanner();
  pairCard.hidden = false;
  hubUrlInput.value = effectiveHubBase();
});
scanFileInput.addEventListener('change', async () => {
  const file = scanFileInput.files?.[0];
  scanFileInput.value = '';
  if (!file) return;
  scanError.hidden = true;
  scanHint.textContent = 'Reading QR code from photo…';
  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file'));
      el.src = objUrl;
    });

    const BarcodeDetectorCtor = (window as unknown as {
      BarcodeDetector?: new (opts: { formats: string[] }) => {
        detect: (source: HTMLCanvasElement) => Promise<Array<{ rawValue: string }>>;
      };
    }).BarcodeDetector;

    let decoded: string | null = null;
    drawScaled(img, img.naturalWidth || img.width, img.naturalHeight || img.height, 1000);
    if (BarcodeDetectorCtor) {
      try {
        const hits = await new BarcodeDetectorCtor({ formats: ['qr_code'] }).detect(scanCanvas);
        if (hits[0]?.rawValue) decoded = hits[0].rawValue;
      } catch {
        // fall through to jsQR
      }
    }
    if (!decoded) decoded = decodeCanvasWithJsQr(scanCanvas);
    if (!decoded) {
      scanError.textContent = 'No QR code found in that photo. Move closer and make sure the whole square QR is visible.';
      scanError.hidden = false;
      scanHint.textContent = 'Point your camera at the QR code shown on Navi Desktop.';
      return;
    }
    handleScannedQrText(decoded);
  } catch (err) {
    scanError.textContent = `Could not read image: ${err instanceof Error ? err.message : String(err)}`;
    scanError.hidden = false;
  } finally {
    URL.revokeObjectURL(objUrl);
  }
});
btnPair.addEventListener('click', () => void pairWithPin());
pinInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void pairWithPin();
});
btnToggleSpeak.addEventListener('click', () => {
  speakEnabled = !speakEnabled;
  settings.speak = speakEnabled;
  chkSpeakReplies.checked = speakEnabled;
  if (!speakEnabled && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
  saveSettings();
  updateSpeakButton();
  if (isConnectedToDesktop()) {
    void sendCommand({ action: speakEnabled ? 'speak_unmute' : 'speak_mute' });
  }
});

// ============================================================================
// Hello Navi Wake Word, Background WakeLock, Permissions & Floating Mini Mascot
// ============================================================================
type SpeechRecCtor = new () => {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: {
    resultIndex?: number;
    results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
  }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  start(): void;
  stop(): void;
};

const SpeechRecImpl: SpeechRecCtor | undefined = (
  window as unknown as { SpeechRecognition?: SpeechRecCtor; webkitSpeechRecognition?: SpeechRecCtor }
).SpeechRecognition ?? (
  window as unknown as { webkitSpeechRecognition?: SpeechRecCtor }
).webkitSpeechRecognition;

const WAKE_RE = /\b(?:hello|hey|hay|hi|ok|okay|yo)\s+navi\b[,:\s]*(.*)/i;
const BARE_NAVI_RE = /^\s*navi[,:\s]+(.+)/i;

let ttsSpeaking = false;
let wakeRec: InstanceType<SpeechRecCtor> | null = null;
let wakeActive = false;
let wakeAwaitingCmdUntil = 0;
let wakeRestartTimer: number | null = null;
let wakeLockSentinel: { release: () => Promise<void> } | null = null;
let mobileTinyAsr: TinyAsrClient | null = null;

function ensureMobileTinyAsr(): TinyAsrClient | null {
  const base = effectiveHubBase();
  if (!base || settings.voiceEngine !== 'tinyasr') return null;
  const targetUrl = `${base}/tinyasr/`;
  if (!mobileTinyAsr) {
    mobileTinyAsr = new TinyAsrClient({
      baseUrl: targetUrl,
      getVoiceprint: () => voiceprintProfile,
      lang: settings.voiceLang,
      bypassWake: settings.liveTalk,
      callbacks: {
        onStatus: (status, detail) => {
          tinyAsrStatusText.textContent = detail ?? `TinyASR ${status}`;
          if (status === 'listening') {
            btnVoice.classList.add('listening');
            setAllMoods('listening');
          } else if (status === 'idle') {
            btnVoice.classList.remove('listening');
          } else if (status === 'error') {
            btnVoice.classList.remove('listening');
            setAllMoods('error', 2000);
          }
        },
        onWakeState: (awake, seconds) => {
          if (awake) {
            playWakeChime();
            setAllMoods('listening', (seconds ?? 5) * 1000, 'idle');
            localLog('info', '[Hello Navi]', `Listening for ${seconds ?? 5}s…`);
          }
        },
        onHearing: (partial) => {
          connText.textContent = `Hearing: ${partial.slice(0, 38)}`;
        },
        onVoiceVerify: (outcome, heardText) => {
          if (!outcome.checked) return;
          const pct = Math.round(outcome.score * 100);
          if (outcome.matched) {
            voiceLockStatusText.textContent = `Verified (${pct}% match).`;
          } else {
            voiceLockStatusText.textContent = `Ignored unknown voice (${pct}%).`;
            localLog('blocked', `Voice Lock ignored (${pct}%)`, `"${heardText}"`);
          }
        },
        onCommand: (text, meta) => {
          if (meta.wakeOnly) {
            speak('Yes?');
            return;
          }
          if (/\b(?:bye\s+navi|stop\s+listening|go\s+to\s+sleep|sleep\s+navi)\b/i.test(text)) {
            settings.liveTalk = false;
            chkLiveTalk.checked = false;
            saveSettings();
            speak('Okay, pausing live talk.');
            if (!settings.wakeWord) stopWakeWord();
            return;
          }
          setAllMoods('acting', 1600, settings.liveTalk || settings.wakeWord ? 'listening' : 'idle');
          void sendCommand({ text });
        },
      },
    });
  } else {
    mobileTinyAsr.setBypassWake(settings.liveTalk);
  }
  return mobileTinyAsr;
}

function playWakeChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(990, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    // ignore audio chime errors
  }
}

function updateWakeUi(): void {
  const activeMode = settings.liveTalk || settings.wakeWord;
  wakeBadge.hidden = !activeMode;
  wakeBadge.textContent = settings.liveTalk ? 'LIVE TALK' : 'WAKE';
  miniWakeDot.hidden = !activeMode;
  miniBtnWake.classList.toggle('on', activeMode);
  miniBtnWake.innerHTML = `${WAKE_ICON}${settings.liveTalk ? 'Live Talk' : settings.wakeWord ? 'Wake ON' : 'Wake'}`;
  miniStatusLabel.textContent = settings.liveTalk
    ? 'Live Talk active'
    : settings.wakeWord
      ? 'Wake: Hello Navi'
      : 'Navi Mini';
  wakeStatusText.textContent = !SpeechRecImpl
    ? 'Voice recognition unavailable in this browser.'
    : settings.liveTalk
      ? 'Live Talk ON — speak naturally without repeating "Hello Navi".'
      : settings.wakeWord
        ? wakeActive
          ? 'Active — say "Hello Navi, open youtube" anytime.'
          : 'Starting microphone listener…'
        : 'Say "Hello Navi", "Hey Navi", or "Ok Navi" to activate hands-free.';
}

function stopWakeWord(): void {
  if (wakeRestartTimer !== null) {
    window.clearTimeout(wakeRestartTimer);
    wakeRestartTimer = null;
  }
  wakeActive = false;
  try { wakeRec?.stop(); } catch {}
  wakeRec = null;
  mobileTinyAsr?.stop();
  updateWakeUi();
}

function startWakeWord(): void {
  if (!settings.wakeWord && !settings.liveTalk) {
    updateWakeUi();
    return;
  }
  // Prefer on-device TinyASR when enabled and Desktop Hub serves models
  if (settings.voiceEngine === 'tinyasr' && effectiveHubBase()) {
    const client = ensureMobileTinyAsr();
    if (client && !client.isRunning()) {
      wakeActive = true;
      void client.start().catch(() => {
        wakeActive = false;
        tinyAsrStatusText.textContent = 'TinyASR unavailable — using browser speech.';
        startBrowserWakeWord();
      });
      updateWakeUi();
      return;
    }
  }
  startBrowserWakeWord();
}

function startBrowserWakeWord(): void {
  if ((!settings.wakeWord && !settings.liveTalk) || !SpeechRecImpl || wakeActive) {
    updateWakeUi();
    return;
  }
  try {
    const rec = new SpeechRecImpl();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (e) => {
      if (ttsSpeaking) return;
      const startIdx = typeof e.resultIndex === 'number' ? e.resultIndex : 0;
      for (let i = startIdx; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal === false) continue;
        const transcript = res?.[0]?.transcript?.trim() ?? '';
        if (!transcript) continue;

        // Allow pausing Live Talk hands-free
        if (/\b(?:bye\s+navi|stop\s+listening|go\s+to\s+sleep|sleep\s+navi)\b/i.test(transcript)) {
          settings.liveTalk = false;
          chkLiveTalk.checked = false;
          saveSettings();
          speak('Okay, pausing live talk.');
          localLog('info', '[Voice]', 'Live Talk paused');
          if (!settings.wakeWord) stopWakeWord();
          else updateWakeUi();
          continue;
        }

        // Continuous Live Talk: send EVERY sentence straight over WebSocket (no wake word needed!)
        if (settings.liveTalk) {
          setAllMoods('acting', 1600, 'listening');
          void sendCommand({ text: transcript });
          continue;
        }

        const now = Date.now();
        if (now < wakeAwaitingCmdUntil) {
          wakeAwaitingCmdUntil = now + 20_000; // stay in follow-up conversation!
          setAllMoods('acting', 1800, 'listening');
          void sendCommand({ text: transcript });
          continue;
        }

        const wakeMatch = WAKE_RE.exec(transcript) ?? BARE_NAVI_RE.exec(transcript);
        if (wakeMatch) {
          const rest = (wakeMatch[1] ?? '').trim();
          playWakeChime();
          if (rest) {
            setAllMoods('acting', 1800, 'idle');
            localLog('info', '[Hello Navi]', rest);
            void sendCommand({ text: rest });
          } else {
            // Strict 5-second command listening window; turns off if nothing is heard!
            wakeAwaitingCmdUntil = now + 5000;
            setAllMoods('listening', 5000, 'idle');
            localLog('info', '[Hello Navi]', 'Listening for 5 seconds…');
            speak('Yes?');
            window.setTimeout(() => {
              if (wakeAwaitingCmdUntil > 0 && Date.now() >= wakeAwaitingCmdUntil) {
                wakeAwaitingCmdUntil = 0;
                if (!settings.liveTalk) setAllMoods('idle');
              }
            }, 5200);
          }
        }
      }
    };
    rec.onerror = (ev) => {
      if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
        settings.wakeWord = false;
        chkWakeWord.checked = false;
        saveSettings();
        localLog('warn', 'Microphone blocked', 'Tap Allow Mic in Settings to enable Hello Navi.');
        stopWakeWord();
      }
    };
    rec.onend = () => {
      wakeActive = false;
      wakeRec = null;
      if ((settings.wakeWord || settings.liveTalk) && document.visibilityState === 'visible') {
        wakeRestartTimer = window.setTimeout(() => startWakeWord(), 450);
      }
      updateWakeUi();
    };
    wakeRec = rec;
    wakeActive = true;
    rec.start();
    setAllMoods('listening');
    updateWakeUi();
  } catch {
    wakeActive = false;
    updateWakeUi();
  }
}

async function syncWakeLock(): Promise<void> {
  const wl = (navigator as unknown as {
    wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
  }).wakeLock;
  if (!wl) {
    bgStatusText.textContent = settings.bgMode
      ? 'Enabled (battery WakeLock API unsupported on this browser).'
      : 'Keeps screen wake-lock & listener alive while running.';
    return;
  }
  if (settings.bgMode && document.visibilityState === 'visible') {
    try {
      if (!wakeLockSentinel) {
        wakeLockSentinel = await wl.request('screen');
      }
      bgStatusText.textContent = 'Active — screen kept awake & Hello Navi ready.';
    } catch {
      bgStatusText.textContent = 'Could not lock screen awake (check battery saver).';
    }
  } else {
    try { await wakeLockSentinel?.release(); } catch {}
    wakeLockSentinel = null;
    bgStatusText.textContent = 'Keeps screen wake-lock & listener alive while running.';
  }
}

async function refreshPermissionBadges(): Promise<void> {
  if (!navigator.permissions?.query) return;
  for (const [name, el] of [
    ['microphone', permMicState],
    ['camera', permCamState],
  ] as const) {
    try {
      const st = await navigator.permissions.query({ name: name as PermissionName });
      el.textContent = st.state;
      st.onchange = () => { el.textContent = st.state; };
    } catch {
      el.textContent = '?';
    }
  }
}

async function requestMediaPermission(kind: 'audio' | 'video'): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    localLog('warn', 'Permission unavailable', 'Open over HTTPS or install the Android APK.');
    return;
  }
  try {
    const s = await navigator.mediaDevices.getUserMedia(kind === 'audio' ? { audio: true } : { video: true });
    s.getTracks().forEach((t) => t.stop());
    localLog('cmd', `${kind === 'audio' ? 'Microphone' : 'Camera'} allowed`);
  } catch (err) {
    localLog('warn', `${kind === 'audio' ? 'Microphone' : 'Camera'} denied`, String(err));
  }
  void refreshPermissionBadges();
}

function maybeNotifyBackground(): void {
  if (!settings.notifications || !settings.bgMode || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const n = new Notification('Navi is waiting in background', {
      body: settings.wakeWord ? 'Tap to resume "Hello Navi" listening.' : 'Tap to return to Navi.',
      icon: '/icon.svg',
      tag: 'navi-bg',
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // ignore notification errors
  }
}

function applySettingsUi(): void {
  chkLiveTalk.checked = settings.liveTalk;
  chkWakeWord.checked = settings.wakeWord;
  chkBgMode.checked = settings.bgMode;
  chkNotifications.checked = settings.notifications;
  chkMiniMascot.checked = settings.miniMascot;
  chkSpeakReplies.checked = settings.speak;
  selVoiceEngine.value = settings.voiceEngine;
  selVoiceLang.value = settings.voiceLang;
  selVoiceLang.hidden = settings.voiceEngine !== 'tinyasr';
  updateVoiceLockUi();
  speakEnabled = settings.speak;
  updateSpeakButton();
  miniMascotDock.hidden = !settings.miniMascot;
  if (typeof settings.miniRight === 'number' && typeof settings.miniBottom === 'number') {
    miniMascotDock.style.right = `${Math.max(8, Math.min(window.innerWidth - 72, settings.miniRight))}px`;
    miniMascotDock.style.bottom = `${Math.max(8, Math.min(window.innerHeight - 72, settings.miniBottom))}px`;
  }
  notifStatusText.textContent =
    'Notification' in window
      ? `Status: ${Notification.permission}`
      : 'Notifications not supported on this browser.';
  updateWakeUi();
  void syncWakeLock();
}

btnShowSettings.addEventListener('click', () => {
  stopQrScanner();
  pairCard.hidden = true;
  settingsCard.hidden = !settingsCard.hidden;
  void refreshPermissionBadges();
});
btnCloseSettings.addEventListener('click', () => { settingsCard.hidden = true; });

chkLiveTalk.addEventListener('change', async () => {
  settings.liveTalk = chkLiveTalk.checked;
  saveSettings();
  if (settings.liveTalk) {
    await requestMediaPermission('audio');
    startWakeWord();
    localLog('info', 'Continuous Live Talk ON', 'Speak naturally over WebSocket — say "bye navi" to pause.');
  } else if (!settings.wakeWord) {
    stopWakeWord();
    setAllMoods('idle');
  }
  updateWakeUi();
});

chkWakeWord.addEventListener('change', async () => {
  settings.wakeWord = chkWakeWord.checked;
  saveSettings();
  if (settings.wakeWord) {
    await requestMediaPermission('audio');
    startWakeWord();
  } else if (!settings.liveTalk) {
    stopWakeWord();
    setAllMoods('idle');
  }
  updateWakeUi();
});

chkBgMode.addEventListener('change', () => {
  settings.bgMode = chkBgMode.checked;
  saveSettings();
  void syncWakeLock();
});

chkNotifications.addEventListener('change', async () => {
  if (chkNotifications.checked && 'Notification' in window && Notification.permission !== 'granted') {
    const res = await Notification.requestPermission().catch(() => 'denied');
    settings.notifications = res === 'granted';
    chkNotifications.checked = settings.notifications;
  } else {
    settings.notifications = chkNotifications.checked;
  }
  saveSettings();
  applySettingsUi();
});

chkMiniMascot.addEventListener('change', () => {
  settings.miniMascot = chkMiniMascot.checked;
  saveSettings();
  miniMascotDock.hidden = !settings.miniMascot;
});

chkSpeakReplies.addEventListener('change', () => {
  settings.speak = chkSpeakReplies.checked;
  speakEnabled = settings.speak;
  if (!speakEnabled && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
  saveSettings();
  updateSpeakButton();
  if (isConnectedToDesktop()) {
    void sendCommand({ action: speakEnabled ? 'speak_unmute' : 'speak_mute' });
  }
});

selVoiceEngine.addEventListener('change', () => {
  settings.voiceEngine = selVoiceEngine.value === 'browser' ? 'browser' : 'tinyasr';
  selVoiceLang.hidden = settings.voiceEngine !== 'tinyasr';
  saveSettings();
  if (settings.wakeWord || settings.liveTalk) {
    stopWakeWord();
    startWakeWord();
  }
});

selVoiceLang.addEventListener('change', () => {
  settings.voiceLang = selVoiceLang.value as TinyAsrLang;
  saveSettings();
  void mobileTinyAsr?.setLanguage(settings.voiceLang);
});

function updateVoiceLockUi(extra?: string): void {
  if (!voiceprintProfile) {
    chkVoiceLock.checked = false;
    chkVoiceLock.disabled = true;
    btnClearVoice.hidden = true;
    btnEnrollVoice.textContent = 'Enroll (4s)';
    voiceLockStatusText.textContent = extra ?? 'Local voice filter — ignores other voices (not bank-grade auth).';
    return;
  }
  chkVoiceLock.disabled = false;
  chkVoiceLock.checked = voiceprintProfile.enabled;
  btnClearVoice.hidden = false;
  btnEnrollVoice.textContent = 'Add sample (4s)';
  selVoiceLockSens.value = voiceprintProfile.threshold.toFixed(2);
  voiceLockStatusText.textContent =
    extra ??
    (voiceprintProfile.enabled
      ? `Active (${voiceprintProfile.samples} sample · ${Math.round(voiceprintProfile.threshold * 100)}%).`
      : 'Saved locally (toggle on to filter voices).');
}

chkVoiceLock.addEventListener('change', () => {
  if (!voiceprintProfile) return;
  saveVoiceprint({ ...voiceprintProfile, enabled: chkVoiceLock.checked });
  updateVoiceLockUi();
});
selVoiceLockSens.addEventListener('change', () => {
  if (!voiceprintProfile) return;
  saveVoiceprint({ ...voiceprintProfile, threshold: Number(selVoiceLockSens.value) || DEFAULT_VOICE_THRESHOLD });
  updateVoiceLockUi();
});
btnEnrollVoice.addEventListener('click', async () => {
  const wasRunning = Boolean(mobileTinyAsr?.isRunning());
  if (wasRunning) mobileTinyAsr?.stop();
  btnEnrollVoice.disabled = true;
  btnEnrollVoice.textContent = 'Recording…';
  updateVoiceLockUi('Speak naturally for 4 seconds…');
  try {
    const pcm = await recordVoiceSample(4000);
    const res = extractVoiceprint(pcm);
    if (!res || res.voicedSec < MIN_ENROLL_VOICED_SEC) {
      updateVoiceLockUi('Too quiet — speak closer to the mic and retry.');
      return;
    }
    const threshold = Number(selVoiceLockSens.value) || voiceprintProfile?.threshold || DEFAULT_VOICE_THRESHOLD;
    const embedding = voiceprintProfile
      ? averageVoiceprints(voiceprintProfile.embedding, res.embedding, voiceprintProfile.samples)
      : res.embedding;
    saveVoiceprint({
      enabled: true,
      ownerName: 'My Voice',
      threshold,
      embedding,
      samples: (voiceprintProfile?.samples ?? 0) + 1,
      enrolledAt: Date.now(),
    });
    updateVoiceLockUi(`Saved sample #${voiceprintProfile!.samples} (${res.voicedSec.toFixed(1)}s speech).`);
  } catch (err) {
    updateVoiceLockUi(`Mic error: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    btnEnrollVoice.disabled = false;
    btnEnrollVoice.textContent = voiceprintProfile ? 'Add sample (4s)' : 'Enroll (4s)';
    if (wasRunning) startWakeWord();
  }
});
btnClearVoice.addEventListener('click', () => {
  saveVoiceprint(null);
  updateVoiceLockUi();
});

btnPermMic.addEventListener('click', () => void requestMediaPermission('audio'));
btnPermCam.addEventListener('click', () => void requestMediaPermission('video'));

// Draggable Floating Mini Mascot + Quick Mini Tasks Drawer
(() => {
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let startRight = 16;
  let startBottom = 18;

  miniFab.addEventListener('pointerdown', (e) => {
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    const rect = miniMascotDock.getBoundingClientRect();
    startRight = window.innerWidth - rect.right;
    startBottom = window.innerHeight - rect.bottom;
    miniFab.setPointerCapture(e.pointerId);
  });

  miniFab.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.hypot(dx, dy) > 6) moved = true;
    if (!moved) return;
    const nextRight = Math.max(8, Math.min(window.innerWidth - 72, startRight - dx));
    const nextBottom = Math.max(8, Math.min(window.innerHeight - 72, startBottom - dy));
    miniMascotDock.style.right = `${nextRight}px`;
    miniMascotDock.style.bottom = `${nextBottom}px`;
    settings.miniRight = nextRight;
    settings.miniBottom = nextBottom;
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    if (moved) {
      saveSettings();
    } else {
      miniDrawer.hidden = !miniDrawer.hidden;
      miniMascot.setMood(miniDrawer.hidden ? (settings.wakeWord ? 'listening' : 'idle') : 'happy', 900);
    }
  };
  miniFab.addEventListener('pointerup', endDrag);
  miniFab.addEventListener('pointercancel', endDrag);
})();

btnMiniClose.addEventListener('click', () => { miniDrawer.hidden = true; });
miniBtnMic.addEventListener('click', () => {
  miniDrawer.hidden = true;
  btnVoice.click();
});
miniBtnWake.addEventListener('click', () => {
  chkWakeWord.checked = !chkWakeWord.checked;
  chkWakeWord.dispatchEvent(new Event('change'));
});
miniBtnTime.addEventListener('click', () => {
  miniDrawer.hidden = true;
  void sendCommand({ text: 'what time is it' });
});
miniBtnBattery.addEventListener('click', async () => {
  miniDrawer.hidden = true;
  const nav = navigator as unknown as {
    getBattery?: () => Promise<{ level: number; charging: boolean }>;
  };
  if (nav.getBattery) {
    try {
      const b = await nav.getBattery();
      const msg = `Battery is ${Math.round(b.level * 100)}%${b.charging ? ' and charging.' : '.'}`;
      localLog('cmd', 'Battery', msg);
      speak(msg);
      setAllMoods('happy', 1500);
      return;
    } catch {}
  }
  localLog('info', 'Battery', 'Battery API is not exposed in this browser.');
});
miniBtnNotes.addEventListener('click', () => {
  miniDrawer.hidden = true;
  void sendCommand({ text: 'notes' });
});
miniBtnYoutube.addEventListener('click', () => {
  miniDrawer.hidden = true;
  void sendCommand({ text: 'open youtube' });
});
miniBtnScan.addEventListener('click', () => {
  miniDrawer.hidden = true;
  void startQrScanner();
});
miniBtnSettings.addEventListener('click', () => {
  miniDrawer.hidden = true;
  settingsCard.hidden = false;
  void refreshPermissionBadges();
});
btnClearLog.addEventListener('click', () => {
  logList.innerHTML = '<div class="empty-state">Log cleared.</div>';
});

btnStart.addEventListener('click', () => void sendCommand({ action: 'start' }));
btnStop.addEventListener('click', () => void sendCommand({ action: 'stop' }));
btnRefreshScreen.addEventListener('click', () => void sendCommand({ action: 'refresh_preview' }));
btnMute.addEventListener('click', () => void sendCommand({ action: state.muted ? 'unmute' : 'mute' }));
btnToggleCtrl.addEventListener('click', () =>
  void sendCommand({ action: state.controlEnabled ? 'control_off' : 'control_on' }),
);
btnUnpair.addEventListener('click', () => clearPairing());

btnSend.addEventListener('click', () => {
  const text = cmdInput.value.trim();
  if (!text) return;
  void sendCommand({ text });
  cmdInput.value = '';
});
cmdInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const text = cmdInput.value.trim();
    if (!text) return;
    void sendCommand({ text });
    cmdInput.value = '';
  }
});

// Bootstrap
renderPresets();
updateSpeakButton();
setupVoiceButton();

if ('serviceWorker' in navigator && !('Capacitor' in window)) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// One-tap PWA install prompt on Android/Desktop Chrome
let deferredInstallPrompt: { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> } | null = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e as unknown as typeof deferredInstallPrompt;
  btnInstallApp.hidden = false;
});
btnInstallApp.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  await deferredInstallPrompt.prompt();
  deferredInstallPrompt = null;
  btnInstallApp.hidden = true;
});

// Auto-reconnect immediately when phone wakes up or switches between Wi-Fi and mobile data
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void syncWakeLock();
    if (settings.wakeWord && !wakeActive) startWakeWord();
    if (token && effectiveHubBase() && !isConnectedToDesktop() && reconnectAttempts < 3) {
      connectWs();
    }
  } else {
    maybeNotifyBackground();
  }
});
window.addEventListener('online', () => {
  reconnectAttempts = 0;
  if (token && effectiveHubBase() && !isConnectedToDesktop()) {
    connectWs();
  }
});

const hash = window.location.hash;
if (hash.includes('pair=')) {
  const hashParams = new URLSearchParams(hash.slice(1));
  const p = hashParams.get('pair');
  const h = hashParams.get('hub');
  if (p) {
    token = p;
    localStorage.setItem(TOKEN_KEY, token);
  }
  if (h) {
    hubBase = h.replace(/\/+$/, '');
    localStorage.setItem(HUB_URL_KEY, hubBase);
  }
  window.history.replaceState(null, '', window.location.pathname);
} else {
  token = localStorage.getItem(TOKEN_KEY) ?? '';
  hubBase = localStorage.getItem(HUB_URL_KEY) ?? '';
}

hubUrlInput.value = effectiveHubBase();

if (token && effectiveHubBase()) {
  connectWs();
} else {
  setDesktopModeUi(false);
}

applySettingsUi();
void refreshPermissionBadges();
if (settings.wakeWord || settings.liveTalk) startWakeWord();
