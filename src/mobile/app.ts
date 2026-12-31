import { inferMoodFromText, NaviMascot } from './mascot.js';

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

function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.dataset.theme = theme;
  btnThemeToggle.textContent = theme === 'dark' ? '☀' : '☾';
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
const btnSwitchToPin = $<HTMLButtonElement>('btnSwitchToPin');
const scanCard = $('scanCard');
const scanVideo = $<HTMLVideoElement>('scanVideo');
const scanCanvas = $<HTMLCanvasElement>('scanCanvas');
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
let speakEnabled = localStorage.getItem(SPEAK_KEY) !== '0';
let state: Snapshot = {
  sessionState: 'ready',
  muted: false,
  controlEnabled: false,
  signedIn: false,
  previewDataUrl: null,
  logs: [],
};
let reconnectTimer: number | null = null;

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
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech synthesis errors
  }
}

function updateSpeakButton(): void {
  btnToggleSpeak.textContent = speakEnabled ? 'Voice: ON' : 'Voice: OFF';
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
    logList.innerHTML = '<div class="muted center">Navi is ready!</div>';
    return;
  }
  for (const entry of logs.slice(-80)) {
    appendLogRow(entry);
  }
}

function appendLogRow(entry: LogEntry): void {
  const placeholder = logList.querySelector('.center');
  if (placeholder) placeholder.remove();
  mobileMascot.setMood(
    inferMoodFromText(`${entry.title} ${entry.detail ?? ''}`, entry.level),
    entry.level === 'error' ? 2400 : 1600,
    state.sessionState === 'active' ? 'listening' : 'idle',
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
      if (msg.type === 'snapshot') applyState(msg.data);
      else if (msg.type === 'state') applyState(msg.data);
      else if (msg.type === 'skills' && Array.isArray(msg.data)) renderSkills(msg.data);
      else if (msg.type === 'log') appendLogRow(msg.data);
      else if (msg.type === 'preview' && msg.dataUrl) applyState({ previewDataUrl: msg.dataUrl });
    } catch {
      // ignore malformed messages
    }
  };

  socket.onerror = () => {
    if (!isConnectedToDesktop()) {
      connText.textContent = `Could not reach ${base}`;
      localLog('warn', 'Connection failed', `Check that Navi Desktop is open and reachable at ${base}`);
    }
  };

  socket.onclose = (event) => {
    if (event.code === 4001 || event.code === 1008) {
      clearPairing('Pairing expired or rotated. Re-scan QR code from Navi Desktop.');
      return;
    }
    setDesktopModeUi(false);
    if (token && effectiveHubBase()) {
      connText.textContent = 'Reconnecting to Desktop…';
      reconnectTimer = window.setTimeout(connectWs, 3500);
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
    btnVoice.textContent = '…';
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
      btnVoice.textContent = 'Mic';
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

function stopQrScanner(): void {
  if (scanRafId !== null) {
    window.cancelAnimationFrame(scanRafId);
    scanRafId = null;
  }
  scanStream?.getTracks().forEach((t) => t.stop());
  scanStream = null;
  scanVideo.srcObject = null;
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
  pairCard.hidden = true;
  scanError.hidden = true;
  scanHint.textContent = 'Point your camera at the QR code shown on Navi Desktop.';
  scanCard.hidden = false;

  scanVideo.setAttribute('autoplay', '');
  scanVideo.setAttribute('muted', '');
  scanVideo.setAttribute('playsinline', '');

  const isSecure = window.isSecureContext || window.location.hostname === 'localhost';
  if (!isSecure) {
    scanError.textContent =
      'Live camera requires HTTPS. Tap "Scan from Photo" below (works on HTTP), or open Navi via https://navi-iota-umber.vercel.app.';
    scanError.hidden = false;
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    scanError.textContent = 'Live camera unavailable here. Tap "Scan from Photo" or "Use PIN instead".';
    scanError.hidden = false;
    return;
  }

  try {
    scanStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
    scanVideo.srcObject = scanStream;
    await scanVideo.play();
  } catch (err) {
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
  localStorage.setItem(SPEAK_KEY, speakEnabled ? '1' : '0');
  updateSpeakButton();
});
btnClearLog.addEventListener('click', () => {
  logList.innerHTML = '<div class="muted center">Log cleared.</div>';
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
  if (document.visibilityState === 'visible' && token && effectiveHubBase() && !isConnectedToDesktop()) {
    connectWs();
  }
});
window.addEventListener('online', () => {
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
