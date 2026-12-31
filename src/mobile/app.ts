interface LogEntry {
  id: number;
  ts: number;
  level: string;
  title: string;
  detail?: string;
}

interface Snapshot {
  sessionState: string;
  muted: boolean;
  controlEnabled: boolean;
  signedIn: boolean;
  previewDataUrl: string | null;
  logs: LogEntry[];
}

const TOKEN_KEY = 'navi_phone_token';
const DEFAULT_PRESETS = [
  'help',
  'status',
  'screenshot',
  'open notepad',
  'open calc',
  'notes',
];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const orb = $('orb');
const connText = $('connText');
const modeBadge = $('modeBadge');
const stateBadge = $('stateBadge');
const pairCard = $('pairCard');
const pinInput = $<HTMLInputElement>('pinInput');
const btnPair = $<HTMLButtonElement>('btnPair');
const pairError = $('pairError');
const controller = $('controller');
const previewImg = $<HTMLImageElement>('previewImg');
const previewEmpty = $('previewEmpty');
const btnStart = $<HTMLButtonElement>('btnStart');
const btnMute = $<HTMLButtonElement>('btnMute');
const btnToggleCtrl = $<HTMLButtonElement>('btnToggleCtrl');
const btnStop = $<HTMLButtonElement>('btnStop');
const btnUnpair = $<HTMLButtonElement>('btnUnpair');
const cmdInput = $<HTMLInputElement>('cmdInput');
const btnVoice = $<HTMLButtonElement>('btnVoice');
const btnSend = $<HTMLButtonElement>('btnSend');
const presetChips = $('presetChips');
const logList = $('logList');

let token = '';
let ws: WebSocket | null = null;
let state: Snapshot = {
  sessionState: 'idle',
  muted: false,
  controlEnabled: false,
  signedIn: false,
  previewDataUrl: null,
  logs: [],
};
let reconnectTimer: number | null = null;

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
    logList.innerHTML = '<div class="muted center">Synced with Navi Desktop</div>';
    return;
  }
  for (const entry of logs.slice(-80)) {
    appendLogRow(entry);
  }
}

function appendLogRow(entry: LogEntry): void {
  const placeholder = logList.querySelector('.center');
  if (placeholder) placeholder.remove();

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

function applyState(next: Partial<Snapshot>): void {
  state = { ...state, ...next };
  stateBadge.textContent = state.sessionState;
  stateBadge.className = `pill ${state.sessionState === 'active' ? 'active' : state.sessionState === 'connecting' ? 'warn' : ''}`;
  orb.classList.toggle('active', state.sessionState === 'active' || state.sessionState === 'connecting');

  modeBadge.textContent = state.controlEnabled ? 'CTRL' : 'RO';
  modeBadge.className = `pill ${state.controlEnabled ? 'warn' : ''}`;

  btnMute.textContent = state.muted ? 'Unmute' : 'Mute';
  btnToggleCtrl.textContent = state.controlEnabled ? 'Lock (RO)' : 'Enable Ctrl';

  if (state.previewDataUrl) {
    previewImg.src = state.previewDataUrl;
    previewImg.hidden = false;
    previewEmpty.hidden = true;
  }
  if (next.logs) {
    renderLogs(next.logs);
  }
}

function showPairedUi(paired: boolean): void {
  pairCard.hidden = paired;
  controller.hidden = !paired;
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
  connText.textContent = 'Not paired';
  showPairedUi(false);
  if (message) {
    pairError.textContent = message;
    pairError.hidden = false;
  }
}

function connectWs(): void {
  if (!token) return;
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`);
  ws = socket;

  socket.onopen = () => {
    connText.textContent = 'Connected to Desktop';
    showPairedUi(true);
    pairError.hidden = true;
  };

  socket.onmessage = (event) => {
    try {
      const msg = JSON.parse(String(event.data));
      if (msg.type === 'snapshot') applyState(msg.data);
      else if (msg.type === 'state') applyState(msg.data);
      else if (msg.type === 'log') appendLogRow(msg.data);
      else if (msg.type === 'preview' && msg.dataUrl) applyState({ previewDataUrl: msg.dataUrl });
    } catch {
      // ignore malformed messages
    }
  };

  socket.onclose = (event) => {
    if (event.code === 4001 || event.code === 1008) {
      clearPairing('Pairing expired or rotated. Re-scan QR code from Navi Desktop.');
      return;
    }
    connText.textContent = 'Reconnecting…';
    if (token) {
      reconnectTimer = window.setTimeout(connectWs, 2500);
    }
  };
}

async function sendCommand(payload: { text?: string; action?: string }): Promise<void> {
  if (!token) return;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'command', ...payload }));
    return;
  }
  const res = await fetch('/api/command', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  if (res.status === 401) {
    clearPairing('Session expired. Pair again.');
  }
}

async function pairWithPin(): Promise<void> {
  pairError.hidden = true;
  const pin = pinInput.value.trim();
  if (pin.length !== 6) {
    pairError.textContent = 'Enter the 6-digit PIN shown on Navi Desktop.';
    pairError.hidden = false;
    return;
  }
  const res = await fetch('/api/pair', {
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
  token = data.token;
  localStorage.setItem(TOKEN_KEY, token);
  pinInput.value = '';
  connectWs();
}

// Speech recognition for quick voice commands on phone browsers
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
        cmdInput.value = transcript;
        void sendCommand({ text: transcript });
        cmdInput.value = '';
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

btnPair.addEventListener('click', () => void pairWithPin());
pinInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void pairWithPin();
});

btnStart.addEventListener('click', () => void sendCommand({ action: 'start' }));
btnStop.addEventListener('click', () => void sendCommand({ action: 'stop' }));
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

// Bootstrap: auto-pair from QR hash (#pair=...) and immediately clean URL bar
renderPresets();
setupVoiceButton();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

const hash = window.location.hash;
if (hash.startsWith('#pair=')) {
  token = decodeURIComponent(hash.slice('#pair='.length));
  localStorage.setItem(TOKEN_KEY, token);
  window.history.replaceState(null, '', window.location.pathname);
} else {
  token = localStorage.getItem(TOKEN_KEY) ?? '';
}

if (token) {
  connectWs();
} else {
  showPairedUi(false);
}
