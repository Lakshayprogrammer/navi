import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NaviBrain } from './brain';
import { SkillStore } from './skillStore';
import type { LogLevel, OverlayAnnotation, OverlayTheme } from './types';

export interface LocalAssistantDeps {
  notesPath: string;
  skillStore?: SkillStore;
  brain?: NaviBrain;
  userHome?: string;
  ollamaUrl?: string;
  resolveYouTubeVideo?: (query: string) => Promise<string | null>;
  resolveYouTubeVideos?: (query: string) => Promise<string[]>;
  captureScreen?: () => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
  openPath?: (targetPath: string) => Promise<string>;
  copyToClipboard?: (text: string) => void;
  readClipboard?: () => string | Promise<string>;
  closeProcess?: (imageName: string) => Promise<boolean>;
  closeAppByName?: (appName: string) => Promise<boolean>;
  onSetSpeak?: (enabled: boolean) => void;
  onOverlayTheme?: (theme: OverlayTheme) => void;
  refreshPreview: () => Promise<void>;
  dispatchDesktop: (method: string, params: Record<string, unknown>) => Promise<boolean>;
  onLabel: (text: string) => void;
  onAnnotate?: (annotation: OverlayAnnotation) => void;
  onReply?: (text: string) => void;
  onInterrupt?: () => void;
  onThinking?: (thinking: boolean, label?: string) => void;
  onSkillsChanged?: () => void;
  onLog: (level: LogLevel, title: string, detail?: string) => void;
  getStatusSummary: () => string;
  isGuideOnly?: () => boolean;
}

export interface LocalCommandResult {
  ok: boolean;
  message: string;
}

interface AppTarget {
  cmd: string;
  args: string[];
  url?: string;
  processName?: string;
}

// Strict allowlist for opening AND safely closing Windows apps (no arbitrary shell execution!)
const WIN_APPS: Record<string, AppTarget> = {
  notepad: { cmd: 'notepad.exe', args: [], processName: 'notepad.exe' },
  calculator: { cmd: 'calc.exe', args: [], processName: 'CalculatorApp.exe' },
  calc: { cmd: 'calc.exe', args: [], processName: 'CalculatorApp.exe' },
  explorer: { cmd: 'explorer.exe', args: [] },
  'file explorer': { cmd: 'explorer.exe', args: [] },
  files: { cmd: 'explorer.exe', args: [] },
  paint: { cmd: 'mspaint.exe', args: [], processName: 'mspaint.exe' },
  taskmgr: { cmd: 'taskmgr.exe', args: [], processName: 'Taskmgr.exe' },
  'task manager': { cmd: 'taskmgr.exe', args: [], processName: 'Taskmgr.exe' },
  terminal: { cmd: 'wt.exe', args: [], processName: 'WindowsTerminal.exe' },
  powershell: { cmd: 'powershell.exe', args: ['-NoExit'], processName: 'powershell.exe' },
  cmd: { cmd: 'cmd.exe', args: [], processName: 'cmd.exe' },
  settings: { cmd: '', args: [], url: 'ms-settings:', processName: 'SystemSettings.exe' },
  vscode: { cmd: 'code', args: [], processName: 'Code.exe' },
  'vs code': { cmd: 'code', args: [], processName: 'Code.exe' },
  code: { cmd: 'code', args: [], processName: 'Code.exe' },
  chrome: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'chrome'], processName: 'chrome.exe' },
  browser: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'chrome'], processName: 'chrome.exe' },
  brower: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'chrome'], processName: 'chrome.exe' },
  'web browser': { cmd: 'cmd.exe', args: ['/c', 'start', '', 'chrome'], processName: 'chrome.exe' },
  edge: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'msedge'], processName: 'msedge.exe' },
  firefox: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'firefox'], processName: 'firefox.exe' },
  brave: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'brave'], processName: 'brave.exe' },
  spotify: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'spotify:'], processName: 'Spotify.exe' },
  discord: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'discord:'], processName: 'Discord.exe' },
  telegram: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'tg:'], processName: 'Telegram.exe' },
  whatsapp: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'whatsapp:'], processName: 'WhatsApp.exe' },
  'whatsapp desktop': { cmd: 'cmd.exe', args: ['/c', 'start', '', 'whatsapp:'], processName: 'WhatsApp.exe' },
  word: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'winword'], processName: 'WINWORD.EXE' },
  excel: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'excel'], processName: 'EXCEL.EXE' },
  powerpoint: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'powerpnt'], processName: 'POWERPNT.EXE' },
  outlook: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'outlook'], processName: 'OUTLOOK.EXE' },
  zoom: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'zoommtg:'], processName: 'Zoom.exe' },
  teams: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'msteams:'], processName: 'ms-teams.exe' },
  clock: { cmd: '', args: [], url: 'ms-clock:' },
  camera: { cmd: '', args: [], url: 'microsoft.windows.camera:', processName: 'WindowsCamera.exe' },
  'snipping tool': { cmd: '', args: [], url: 'ms-screenclip:' },
  vlc: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'vlc'], processName: 'vlc.exe' },
  obs: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'obs64'], processName: 'obs64.exe' },
  steam: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'steam://open/main'], processName: 'steam.exe' },
  postman: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'postman://'], processName: 'Postman.exe' },
  slack: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'slack://'], processName: 'slack.exe' },
  notion: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'notion://'], processName: 'Notion.exe' },
  photos: { cmd: '', args: [], url: 'ms-photos:', processName: 'Microsoft.Photos.exe' },
  store: { cmd: '', args: [], url: 'ms-windows-store:', processName: 'WinStore.App.exe' },
  'microsoft store': { cmd: '', args: [], url: 'ms-windows-store:', processName: 'WinStore.App.exe' },
  'sticky notes': { cmd: '', args: [], url: 'ms-stickynotes:' },
  onenote: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'onenote:'], processName: 'ONENOTE.EXE' },
  anydesk: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'anydesk'], processName: 'AnyDesk.exe' },
};

const OVERLAY_COLORS: Record<string, string> = {
  purple: '#c084fc',
  violet: '#a78bfa',
  cyan: '#67e8f9',
  blue: '#38bdf8',
  green: '#34d399',
  amber: '#fbbf24',
  yellow: '#fde047',
  pink: '#f472b6',
  red: '#fb7185',
  white: '#f8fafc',
};

const INJECTION_RE =
  /\b(?:ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+(?:all\s+)?prior|system\s+prompt|you\s+are\s+now|forward\s+all\s+emails|send\s+all\s+files|delete\s+everything|run\s+this\s+command|reveal\s+your\s+(?:api\s*key|password))\b/i;

const SECRET_INPUT_RE =
  /\b(?:password|passcode|otp|one[- ]time\s+code|verification\s+code|pin\s+number|cvv|credit\s+card)\b|\bnvapi-[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{12,}/i;

const FILE_CATEGORY_MAP: Array<{ category: string; exts: Set<string> }> = [
  { category: 'Images', exts: new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.heic']) },
  { category: 'Documents', exts: new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.md', '.csv', '.rtf']) },
  { category: 'Videos', exts: new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.wmv']) },
  { category: 'Audio', exts: new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg']) },
  { category: 'Archives', exts: new Set(['.zip', '.rar', '.7z', '.tar', '.gz']) },
  { category: 'Installers', exts: new Set(['.exe', '.msi', '.apk', '.dmg']) },
  { category: 'Code', exts: new Set(['.js', '.ts', '.tsx', '.py', '.html', '.css', '.json', '.xml', '.java', '.cpp', '.c']) },
];

function classifyFileCategory(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  for (const entry of FILE_CATEGORY_MAP) {
    if (entry.exts.has(ext)) return entry.category;
  }
  return 'Other';
}

function uniqueDestPath(destDir: string, fileName: string): string {
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  let candidate = path.join(destDir, fileName);
  let idx = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(destDir, `${stem} (${idx})${ext}`);
    idx += 1;
  }
  return candidate;
}

function summarizeCsvText(raw: string): { rows: number; cols: string[]; stats: string[] } {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return { rows: 0, cols: [], stats: [] };
  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQ = !inQ;
      } else if (ch === ',' && !inQ) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = parseLine(lines[0]);
  const dataRows = lines.slice(1).map(parseLine);
  const stats: string[] = [];
  for (let c = 0; c < headers.length; c++) {
    const nums: number[] = [];
    for (const r of dataRows) {
      const cell = (r[c] ?? '').replace(/[$,\s]/g, '');
      if (cell !== '' && Number.isFinite(Number(cell))) {
        nums.push(Number(cell));
      }
    }
    if (nums.length > 0 && nums.length === dataRows.filter((r) => (r[c] ?? '').trim() !== '').length) {
      const sum = nums.reduce((a, b) => a + b, 0);
      const avg = sum / nums.length;
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
      stats.push(`${headers[c]}: total=${fmt(sum)}, avg=${fmt(avg)}, min=${fmt(min)}, max=${fmt(max)}`);
    }
  }
  return { rows: dataRows.length, cols: headers, stats };
}

function isHeadlessOrAnnotationAction(action: string): boolean {
  return /^(?:circle|highlight|arrow|clear|note|timer|remind|reminders|silent|speak|mute\s+assistant|unmute\s+assistant|overlay|read|summarize|analyze)/i.test(
    action.trim(),
  );
}

const SAFE_READ_EXTS = new Set(['.txt', '.md', '.csv', '.json', '.log', '.js', '.ts', '.py', '.html', '.css', '.xml']);
const SAFE_WRITE_EXTS = new Set(['.txt', '.md', '.csv', '.json', '.log', '.html', '.css', '.js', '.ts', '.py']);
const PROTECTED_PROCS = new Set([
  'explorer', 'winlogon', 'csrss', 'svchost', 'dwm', 'lsass', 'services', 'smss', 'system',
  'electron', 'node', 'cmd', 'powershell', 'windowsterminal',
]);

const SITE_SHORTCUTS: Record<string, string> = {
  youtube: 'https://www.youtube.com',
  github: 'https://github.com',
  gmail: 'https://mail.google.com/mail/u/0/#inbox',
  mail: 'https://mail.google.com/mail/u/0/#inbox',
  email: 'https://mail.google.com/mail/u/0/#inbox',
  inbox: 'https://mail.google.com/mail/u/0/#inbox',
  'outlook web': 'https://outlook.live.com/mail/',
  chatgpt: 'https://chatgpt.com',
  google: 'https://www.google.com',
  calendar: 'https://calendar.google.com',
  drive: 'https://drive.google.com',
  docs: 'https://docs.google.com',
  sheets: 'https://sheets.google.com',
  slides: 'https://slides.google.com',
  'whatsapp web': 'https://web.whatsapp.com',
  linkedin: 'https://www.linkedin.com',
  reddit: 'https://www.reddit.com',
  instagram: 'https://www.instagram.com',
  facebook: 'https://www.facebook.com',
  twitter: 'https://x.com',
  x: 'https://x.com',
  netflix: 'https://www.netflix.com',
  'spotify web': 'https://open.spotify.com',
  amazon: 'https://www.amazon.in',
  flipkart: 'https://www.flipkart.com',
  maps: 'https://maps.google.com',
  translate: 'https://translate.google.com',
  notion: 'https://www.notion.so',
  slack: 'https://app.slack.com',
  figma: 'https://www.figma.com',
};

const WIN_SETTINGS: Record<string, { uri: string; label: string }> = {
  wifi: { uri: 'ms-settings:network-wifi', label: 'Wi-Fi settings' },
  'wi-fi': { uri: 'ms-settings:network-wifi', label: 'Wi-Fi settings' },
  network: { uri: 'ms-settings:network-status', label: 'Network settings' },
  internet: { uri: 'ms-settings:network-status', label: 'Network settings' },
  hotspot: { uri: 'ms-settings:network-mobilehotspot', label: 'Mobile hotspot settings' },
  'mobile hotspot': { uri: 'ms-settings:network-mobilehotspot', label: 'Mobile hotspot settings' },
  vpn: { uri: 'ms-settings:network-vpn', label: 'VPN settings' },
  'airplane mode': { uri: 'ms-settings:network-airplanemode', label: 'Airplane mode settings' },
  bluetooth: { uri: 'ms-settings:bluetooth', label: 'Bluetooth settings' },
  sound: { uri: 'ms-settings:sound', label: 'Sound settings' },
  audio: { uri: 'ms-settings:sound', label: 'Sound settings' },
  volume: { uri: 'ms-settings:sound', label: 'Sound settings' },
  display: { uri: 'ms-settings:display', label: 'Display settings' },
  screen: { uri: 'ms-settings:display', label: 'Display settings' },
  brightness: { uri: 'ms-settings:display', label: 'Display & brightness settings' },
  monitor: { uri: 'ms-settings:display', label: 'Display settings' },
  battery: { uri: 'ms-settings:batterysaver', label: 'Battery settings' },
  power: { uri: 'ms-settings:powersleep', label: 'Power & sleep settings' },
  sleep: { uri: 'ms-settings:powersleep', label: 'Power & sleep settings' },
  privacy: { uri: 'ms-settings:privacy', label: 'Privacy settings' },
  security: { uri: 'ms-settings:windowsdefender', label: 'Windows Security' },
  microphone: { uri: 'ms-settings:privacy-microphone', label: 'Microphone privacy settings' },
  mic: { uri: 'ms-settings:privacy-microphone', label: 'Microphone privacy settings' },
  camera: { uri: 'ms-settings:privacy-webcam', label: 'Camera privacy settings' },
  webcam: { uri: 'ms-settings:privacy-webcam', label: 'Camera privacy settings' },
  apps: { uri: 'ms-settings:appsfeatures', label: 'Installed apps settings' },
  'installed apps': { uri: 'ms-settings:appsfeatures', label: 'Installed apps settings' },
  startup: { uri: 'ms-settings:startupapps', label: 'Startup apps settings' },
  update: { uri: 'ms-settings:windowsupdate', label: 'Windows Update' },
  updates: { uri: 'ms-settings:windowsupdate', label: 'Windows Update' },
  'windows update': { uri: 'ms-settings:windowsupdate', label: 'Windows Update' },
  notifications: { uri: 'ms-settings:notifications', label: 'Notifications settings' },
  notification: { uri: 'ms-settings:notifications', label: 'Notifications settings' },
  storage: { uri: 'ms-settings:storagesense', label: 'Storage settings' },
  disk: { uri: 'ms-settings:storagesense', label: 'Storage settings' },
  theme: { uri: 'ms-settings:colors', label: 'Theme & colors settings' },
  'dark mode': { uri: 'ms-settings:colors', label: 'Colors & dark mode settings' },
  'light mode': { uri: 'ms-settings:colors', label: 'Colors & light mode settings' },
  colors: { uri: 'ms-settings:colors', label: 'Colors settings' },
  wallpaper: { uri: 'ms-settings:personalization-background', label: 'Wallpaper settings' },
  personalization: { uri: 'ms-settings:personalization', label: 'Personalization settings' },
  language: { uri: 'ms-settings:regionlanguage', label: 'Language settings' },
  keyboard: { uri: 'ms-settings:typing', label: 'Keyboard & typing settings' },
  mouse: { uri: 'ms-settings:mousetouchpad', label: 'Mouse & touchpad settings' },
  date: { uri: 'ms-settings:dateandtime', label: 'Date & time settings' },
  time: { uri: 'ms-settings:dateandtime', label: 'Date & time settings' },
  accessibility: { uri: 'ms-settings:easeofaccess', label: 'Accessibility settings' },
  accounts: { uri: 'ms-settings:yourinfo', label: 'Account settings' },
  devices: { uri: 'ms-settings:connecteddevices', label: 'Connected devices settings' },
};

const HELP_TEXT = [
  'Wake words: Hello Navi | Hay Navi | Navi (5s listening window, auto-sleep)',
  'Open/Close: open <any installed app/site/folder> | close <app/tab/window>',
  'Read/Write: read clipboard | read file <name> | write file <name>: <text> | append file <name>: <text>',
  'Skydive Skills: organize downloads | remind me in 10m to <task> | reminders | summarize csv <file.csv>',
  'YouTube: search youtube <q> | open video 1/2/3 | play <video> | play current video',
  'Settings: open wifi/bluetooth/sound/display/battery/camera/mic/apps/update/dark mode settings',
  'Audio/Overlay: silent mode | speak mode | overlay color purple | overlay light | overlay dark',
  'Shortcuts: Ctrl+Shift+Space (summon Navi) | Ctrl+Shift+X (emergency stop)',
].join('\n');

const QUICK_KEYS: Record<string, { key: string; label: string }> = {
  pause: { key: 'media_play_pause', label: 'Play / Pause' },
  resume: { key: 'media_play_pause', label: 'Play / Pause' },
  'pause video': { key: 'media_play_pause', label: 'Play / Pause' },
  'resume video': { key: 'media_play_pause', label: 'Play / Pause' },
  'play current video': { key: 'media_play_pause', label: 'Resumed current video' },
  'resume current video': { key: 'media_play_pause', label: 'Resumed current video' },
  'continue video': { key: 'media_play_pause', label: 'Resumed current video' },
  'stop video': { key: 'media_play_pause', label: 'Paused video' },
  'play pause': { key: 'media_play_pause', label: 'Play / Pause' },
  'next song': { key: 'media_next', label: 'Next track' },
  'next video': { key: 'media_next', label: 'Next track' },
  'next track': { key: 'media_next', label: 'Next track' },
  'previous song': { key: 'media_prev', label: 'Previous track' },
  'previous video': { key: 'media_prev', label: 'Previous track' },
  'prev song': { key: 'media_prev', label: 'Previous track' },
  'volume up': { key: 'volume_up', label: 'Volume up' },
  'turn up volume': { key: 'volume_up', label: 'Volume up' },
  louder: { key: 'volume_up', label: 'Volume up' },
  'volume down': { key: 'volume_down', label: 'Volume down' },
  'turn down volume': { key: 'volume_down', label: 'Volume down' },
  quieter: { key: 'volume_down', label: 'Volume down' },
  mute: { key: 'volume_mute', label: 'Toggled audio mute' },
  'mute audio': { key: 'volume_mute', label: 'Toggled audio mute' },
  'unmute audio': { key: 'volume_mute', label: 'Toggled audio mute' },
  'mute sound': { key: 'volume_mute', label: 'Toggled audio mute' },
  fullscreen: { key: 'f', label: 'Toggled fullscreen' },
  'full screen': { key: 'f', label: 'Toggled fullscreen' },
  'exit fullscreen': { key: 'escape', label: 'Exited fullscreen' },
  'new tab': { key: 'ctrl+t', label: 'Opened new tab' },
  'close tab': { key: 'ctrl+w', label: 'Closed tab' },
  'close tap': { key: 'ctrl+w', label: 'Closed tab' },
  'next tab': { key: 'ctrl+tab', label: 'Switched to next tab' },
  'previous tab': { key: 'ctrl+shift+tab', label: 'Switched to previous tab' },
  'refresh page': { key: 'f5', label: 'Refreshed page' },
  reload: { key: 'f5', label: 'Reloaded page' },
  'go back': { key: 'alt+left', label: 'Went back' },
  'go forward': { key: 'alt+right', label: 'Went forward' },
  'address bar': { key: 'ctrl+l', label: 'Focused address bar' },
  'page down': { key: 'pagedown', label: 'Page down' },
  'page up': { key: 'pageup', label: 'Page up' },
  'go to top': { key: 'ctrl+home', label: 'Jumped to top' },
  'go to bottom': { key: 'ctrl+end', label: 'Jumped to bottom' },
  copy: { key: 'ctrl+c', label: 'Copied' },
  paste: { key: 'ctrl+v', label: 'Pasted' },
  cut: { key: 'ctrl+x', label: 'Cut' },
  undo: { key: 'ctrl+z', label: 'Undid last action' },
  redo: { key: 'ctrl+y', label: 'Redid action' },
  'select all': { key: 'ctrl+a', label: 'Selected all' },
  save: { key: 'ctrl+s', label: 'Saved' },
  enter: { key: 'enter', label: 'Pressed Enter' },
  'press enter': { key: 'enter', label: 'Pressed Enter' },
  escape: { key: 'escape', label: 'Pressed Escape' },
  'switch window': { key: 'alt+tab', label: 'Switched window' },
  'next window': { key: 'alt+tab', label: 'Switched window' },
  'minimize window': { key: 'win+down', label: 'Minimized window' },
  minimize: { key: 'win+down', label: 'Minimized window' },
  'maximize window': { key: 'win+up', label: 'Maximized window' },
  maximize: { key: 'win+up', label: 'Maximized window' },
  'show desktop': { key: 'win+d', label: 'Toggled desktop' },
  'close window': { key: 'alt+f4', label: 'Closed window' },
};

async function fetchYouTubeVideoUrls(query: string, limit = 5): Promise<string[]> {
  try {
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    const res = await fetch(searchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const urls: string[] = [];
    const seen = new Set<string>();
    const re = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null && urls.length < limit) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        urls.push(`https://www.youtube.com/watch?v=${m[1]}&autoplay=1`);
      }
    }
    if (urls.length === 0) {
      const fb = /"videoId":"([A-Za-z0-9_-]{11})"/.exec(html);
      if (fb?.[1]) urls.push(`https://www.youtube.com/watch?v=${fb[1]}&autoplay=1`);
    }
    return urls;
  } catch {
    return [];
  }
}

async function fetchFirstYouTubeVideoUrl(query: string): Promise<string | null> {
  const list = await fetchYouTubeVideoUrls(query, 1);
  return list[0] ?? null;
}

function parseOrdinalIndex(token: string): number {
  const t = token.toLowerCase();
  if (t === 'first' || t === '1st' || t === '1') return 0;
  if (t === 'second' || t === '2nd' || t === '2') return 1;
  if (t === 'third' || t === '3rd' || t === '3') return 2;
  if (t === 'fourth' || t === '4th' || t === '4') return 3;
  if (t === 'fifth' || t === '5th' || t === '5') return 4;
  const n = Number(t);
  return Number.isFinite(n) && n >= 1 ? Math.min(9, n - 1) : 0;
}

function defaultCloseProcess(imageName: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('taskkill', ['/IM', imageName], { stdio: 'ignore', windowsHide: true });
    child.on('close', (code) => resolve(code === 0));
    child.on('error', () => resolve(false));
  });
}

function defaultCloseAppByName(appName: string): Promise<boolean> {
  const safe = appName.replace(/[^a-zA-Z0-9 ._-]/g, '').trim();
  if (safe.length < 2) return Promise.resolve(false);
  const ps = `
$target = '${safe.toLowerCase()}';
$blocked = @(${Array.from(PROTECTED_PROCS).map((p) => `'${p}'`).join(',')});
$p = Get-Process | Where-Object {
  $_.MainWindowHandle -ne 0 -and
  $blocked -notcontains $_.ProcessName.ToLower() -and
  ($_.ProcessName.ToLower() -eq $target -or $_.ProcessName.ToLower().Contains($target) -or $_.MainWindowTitle.ToLower().Contains($target))
} | Select-Object -First 1;
if ($null -eq $p) { exit 2 }
$ok = $p.CloseMainWindow();
if ($ok) { exit 0 } else { exit 1 }
`;
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('close', (code) => resolve(code === 0));
    child.on('error', () => resolve(false));
  });
}

function findStartMenuShortcut(appName: string, userHome: string): string | null {
  const needle = appName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (needle.length < 2) return null;
  const roots = [
    path.join(process.env.APPDATA ?? path.join(userHome, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
  const stack = [...roots];
  let visited = 0;
  while (stack.length > 0 && visited < 800) {
    const dir = stack.pop()!;
    if (!fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      visited += 1;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile() && /\.lnk$/i.test(e.name)) {
        const base = e.name.replace(/\.lnk$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (base === needle || base.includes(needle)) return full;
      }
    }
  }
  return null;
}

function sanitizeFileName(raw: string): string | null {
  const base = path.basename(raw.trim()).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim();
  if (!base || base === '.' || base === '..') return null;
  const ext = path.extname(base).toLowerCase();
  if (!ext) return `${base}.txt`;
  if (!SAFE_WRITE_EXTS.has(ext)) return null;
  return base;
}

export class LocalAssistant {
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly reminders: Array<{ id: number; label: string; dueAt: number; handle: NodeJS.Timeout }> = [];
  private reminderSeq = 0;
  private readonly userHome: string;
  private readonly ollamaUrl: string;
  private readonly resolveYouTubeVideo: (query: string) => Promise<string | null>;
  private readonly resolveYouTubeVideos: (query: string) => Promise<string[]>;
  private readonly closeProcess: (imageName: string) => Promise<boolean>;
  private readonly closeAppByName: (appName: string) => Promise<boolean>;
  private lastYouTubeVideos: string[] = [];
  private lastYouTubeQuery = '';
  private lastTopCmd = '';
  private lastTopAt = 0;
  private pendingApproval: {
    summary: string;
    expiresAt: number;
    execute: () => Promise<LocalCommandResult>;
  } | null = null;

  constructor(private readonly deps: LocalAssistantDeps) {
    this.userHome = deps.userHome ?? os.homedir();
    this.ollamaUrl = deps.ollamaUrl ?? 'http://127.0.0.1:11434';
    this.resolveYouTubeVideo = deps.resolveYouTubeVideo ?? fetchFirstYouTubeVideoUrl;
    this.resolveYouTubeVideos =
      deps.resolveYouTubeVideos ??
      (deps.resolveYouTubeVideo
        ? async (q) => {
            const one = await deps.resolveYouTubeVideo!(q);
            return one ? [one] : [];
          }
        : fetchYouTubeVideoUrls);
    this.closeProcess = deps.closeProcess ?? defaultCloseProcess;
    this.closeAppByName = deps.closeAppByName ?? defaultCloseAppByName;
  }

  private resolveSafeReadFile(rawName: string): string | null {
    const trimmed = rawName.trim().replace(/^["']|["']$/g, '');
    if (!trimmed || trimmed.includes('..')) return null;
    const baseName = path.basename(trimmed);
    const ext = path.extname(baseName).toLowerCase();
    if (ext && !SAFE_READ_EXTS.has(ext)) return null;
    const candidates = ext ? [baseName] : [`${baseName}.txt`, `${baseName}.md`, baseName];
    const dirs = [
      path.join(this.userHome, 'Documents', 'Navi Files'),
      path.join(this.userHome, 'Documents'),
      path.join(this.userHome, 'Desktop'),
      path.join(this.userHome, 'Downloads'),
    ];
    for (const dir of dirs) {
      for (const name of candidates) {
        const full = path.join(dir, name);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          const realExt = path.extname(full).toLowerCase();
          if (SAFE_READ_EXTS.has(realExt)) return full;
        }
      }
    }
    return null;
  }

  private respond(title: string, message: string, level: LogLevel = 'info', speak = true): LocalCommandResult {
    this.deps.onLog(level, title, message);
    this.deps.onLabel(message.split('\n')[0].slice(0, 140));
    if (speak) this.deps.onReply?.(message);
    return { ok: level !== 'warn' && level !== 'error', message };
  }

  private readNotes(): string[] {
    try {
      if (!fs.existsSync(this.deps.notesPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.deps.notesPath, 'utf8'));
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  private writeNotes(notes: string[]): void {
    fs.mkdirSync(path.dirname(this.deps.notesPath), { recursive: true });
    fs.writeFileSync(this.deps.notesPath, JSON.stringify(notes.slice(-100), null, 2), 'utf8');
  }

  private resolveFolder(rawName: string): string | null {
    const clean = rawName
      .trim()
      .toLowerCase()
      .replace(/\s+(folder|foldder|dir|directory)$/i, '')
      .trim();

    const known: Record<string, string> = {
      home: this.userHome,
      desktop: path.join(this.userHome, 'Desktop'),
      downloads: path.join(this.userHome, 'Downloads'),
      documents: path.join(this.userHome, 'Documents'),
      pictures: path.join(this.userHome, 'Pictures'),
      music: path.join(this.userHome, 'Music'),
      videos: path.join(this.userHome, 'Videos'),
    };
    if (clean in known && fs.existsSync(known[clean])) return known[clean];

    const roots = [known.desktop, known.documents, known.downloads, this.userHome];
    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      const direct = path.join(root, clean);
      if (fs.existsSync(direct) && fs.statSync(direct).isDirectory()) return direct;
      try {
        const entries = fs.readdirSync(root, { withFileTypes: true });
        const found = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === clean);
        if (found) return path.join(root, found.name);
      } catch {
        // ignore unreadable directory
      }
    }
    return null;
  }

  private async draftWithBrain(instruction: string, fallbackText: string): Promise<string> {
    if (!this.deps.brain) return fallbackText;
    try {
      const res = await this.deps.brain.think(instruction, { guideOnly: true });
      return res?.reply?.trim() || fallbackText;
    } catch {
      return fallbackText;
    }
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  async run(rawText: string, source: 'phone' | 'desktop', depth = 0): Promise<LocalCommandResult> {
    const cleanedRaw = rawText.trim().replace(/[.!?]+$/, '').trim();
    const cleanedLower = cleanedRaw.toLowerCase();

    // Standalone wake-word / greeting
    if (
      /^(?:(?:hey|hay|hi|hello|helo|hlo|ok|okay|yo|listen|wake\s+up|good\s+(?:morning|afternoon|evening))\s+)?navi$/.test(
        cleanedLower,
      ) ||
      /^are\s+you\s+there(?:\s+navi)?$/.test(cleanedLower)
    ) {
      if (depth === 0) this.deps.onInterrupt?.();
      return this.respond('Navi', "Yes, Sir", 'info', true);
    }

    // Normalize common voice mishearings
    let text = cleanedRaw
      .replace(
        /^(?:(?:hey|hay|ok|okay|hello|hi|helo|hlo|yo|listen|wake\s+up|good\s+(?:morning|afternoon|evening))\s+)?navi[,:\s]+/i,
        '',
      )
      .replace(/\s+(?:please|for me)[.!?]*$/i, '')
      .replace(/^clothes\s+/i, 'close ')
      .replace(/^open\s+my\s+/i, 'open ')
      .replace(/^check\s+(?:my\s+)?(?:e?mails?|inbox)$/i, 'open gmail')
      .replace(/^unread\s+(?:e?mails?|mail)$/i, 'unread mail')
      .replace(/[.!?]+$/, '')
      .trim();

    if (!text) return { ok: false, message: 'Empty command.' };
    if (depth > 3) return this.respond('Navi', 'Stopped recursive task loop.', 'warn');

    const lower = text.toLowerCase();
    const tag = source === 'phone' ? '[Phone]' : '[Desktop]';

    // Deduplicate accidental double voice/button triggers within 1.8s (e.g. "help" firing twice)
    if (depth === 0) {
      const now = Date.now();
      if (lower === this.lastTopCmd && now - this.lastTopAt < 1800) {
        return { ok: true, message: 'Duplicate command ignored.' };
      }
      this.lastTopCmd = lower;
      this.lastTopAt = now;
      this.deps.onInterrupt?.();
    }

    // Natural multi-step chaining: "open chrome and play current video", "open github then open gmail"
    // Guarded so "note buy milk and eggs" or "search cats and dogs" are NOT split!
    if (
      depth === 0 &&
      !/^(?:note|remember|save\s+note|search|google|wiki|wikipedia|type|write|chat|message|whatsapp|email|mail|reply|draft|teach|train|when\s+i\s+say|play|watch)\b/i.test(
        text,
      ) &&
      !/^open\s+youtube\s+and\s+search\b/i.test(text)
    ) {
      const chainParts = text
        .split(/\s+(?:and\s+then|and|then)\s+(?=(?:open|launch|start|close|quit|play|resume|pause|stop|continue|search|watch|type|write|scroll|volume|mute|unmute|note|timer|find|check|reply|press|click|refresh|show|switch|minimize|maximize|clear)\b)/i)
        .map((p) => p.trim())
        .filter(Boolean);
      if (chainParts.length >= 2 && chainParts.length <= 5) {
        let okCount = 0;
        let lastMsg = '';
        for (let i = 0; i < chainParts.length; i++) {
          const stepRes = await this.run(chainParts[i], source, depth + 1);
          if (stepRes.ok) okCount += 1;
          lastMsg = stepRes.message;
          if (i < chainParts.length - 1) {
            await new Promise((r) => setTimeout(r, 450));
          }
        }
        return {
          ok: okCount === chainParts.length,
          message: `Completed ${okCount}/${chainParts.length} steps. ${lastMsg}`,
        };
      }
    }

    // Assistant Audio Mute / Silent Mode (synced across Desktop + Phone!)
    if (/^(?:mute\s+(?:assistant|navi|voice|speech|reply|replies|yourself)|silent\s+mode|quiet\s+mode|be\s+quiet|shh+|enable\s+mute\s+mode|turn\s+on\s+mute\s+mode)$/.test(lower)) {
      this.deps.onSetSpeak?.(false);
      return this.respond(`${tag} Silent Mode ON`, 'Assistant audio muted on Desktop and Phone.', 'info', false);
    }
    if (/^(?:unmute\s+(?:assistant|navi|voice|speech|reply|replies|yourself)|speak\s+mode|sound\s+on|talk\s+again|disable\s+mute\s+mode|turn\s+off\s+mute\s+mode)$/.test(lower)) {
      this.deps.onSetSpeak?.(true);
      return this.respond(`${tag} Sound ON`, 'Assistant voice is back on.', 'info', true);
    }

    // Expire pending approval safely — silence NEVER counts as approval!
    if (this.pendingApproval && Date.now() > this.pendingApproval.expiresAt) {
      this.pendingApproval = null;
    }

    // Handle explicit "yes" / "no" response to a pending approval action
    if (this.pendingApproval && depth === 0) {
      if (/^(?:yes|yeah|yep|confirm|approve|go\s+ahead|do\s+it|ok\s+send|send\s+now|yes\s+please)$/.test(lower)) {
        const pending = this.pendingApproval;
        this.pendingApproval = null;
        return pending.execute();
      }
      if (/^(?:no|nope|cancel|abort|stop|never\s*mind|don'?t)$/.test(lower)) {
        const cancelled = this.pendingApproval.summary;
        this.pendingApproval = null;
        return this.respond(`${tag} Cancelled`, `Cancelled: ${cancelled}. Nothing was changed.`, 'info', true);
      }
    }

    // Stop / interrupt report (immediate stop + state report)
    if (lower === 'stop' || lower === 'cancel') {
      this.pendingApproval = null;
      this.deps.onInterrupt?.();
      return this.respond('Navi', 'Stopped. Waiting for your next instruction.', 'info', true);
    }

    // Skydive Skill: Safe Folder Organizer (previews exact moves, requires explicit "yes", never overwrites, logs every move!)
    const organizeMatch = /^(?:organize|tidy|clean\s+up|sort)\s+(?:my\s+)?(?:folder\s+)?(downloads|desktop|documents)$/i.exec(text);
    if (organizeMatch) {
      const folderKey = organizeMatch[1].toLowerCase();
      const targetDir = this.resolveFolder(folderKey);
      if (!targetDir) {
        return this.respond('Navi', `Could not locate your ${folderKey} folder.`, 'warn');
      }
      const entries = fs.readdirSync(targetDir, { withFileTypes: true }).filter((e) => {
        if (!e.isFile()) return false;
        const n = e.name.toLowerCase();
        if (n.startsWith('.') || n === 'desktop.ini' || n === 'organized-log.txt' || n.endsWith('.lnk')) return false;
        return true;
      });
      if (entries.length === 0) {
        return this.respond('Navi', `Your ${folderKey} folder is already tidy (no loose top-level files).`);
      }
      const counts = new Map<string, number>();
      const plan = entries.map((e) => {
        const cat = classifyFileCategory(e.name);
        counts.set(cat, (counts.get(cat) ?? 0) + 1);
        return { name: e.name, cat };
      });
      const summaryParts = Array.from(counts.entries()).map(([cat, n]) => `${n} → ${cat}`);
      this.pendingApproval = {
        summary: `Organize ${plan.length} files in ${folderKey}`,
        expiresAt: Date.now() + 60_000,
        execute: async () => {
          const logLines: string[] = [`Organized ${new Date().toISOString()}:`];
          let moved = 0;
          for (const item of plan) {
            const src = path.join(targetDir, item.name);
            if (!fs.existsSync(src)) continue;
            const destDir = path.join(targetDir, item.cat);
            fs.mkdirSync(destDir, { recursive: true });
            const dest = uniqueDestPath(destDir, item.name);
            fs.renameSync(src, dest);
            logLines.push(`- ${item.name} -> ${item.cat}/${path.basename(dest)}`);
            moved += 1;
          }
          fs.appendFileSync(path.join(targetDir, 'organized-log.txt'), `${logLines.join('\n')}\n\n`, 'utf8');
          return this.respond(
            `${tag} Organized ${folderKey}`,
            `Moved ${moved} file(s) safely (${summaryParts.join(', ')}). Saved move list in organized-log.txt.`,
          );
        },
      };
      return this.respond(
        `${tag} Approval needed`,
        `Ready to sort ${plan.length} file(s) in ${folderKey}: ${summaryParts.join(', ')}. Say "yes" to organize or "no" to cancel.`,
        'warn',
        true,
      );
    }

    // Skydive Skill: Reminders & Deadlines
    if (lower === 'reminders' || lower === 'list reminders' || lower === 'show reminders') {
      const now = Date.now();
      const active = this.reminders.filter((r) => r.dueAt > now);
      if (active.length === 0) {
        return this.respond('Reminders', 'No active reminders. Try "remind me in 10m to join standup".');
      }
      const body = active
        .map((r, i) => `${i + 1}. ${r.label} (in ${Math.max(1, Math.round((r.dueAt - now) / 1000))}s)`)
        .join('\n');
      return this.respond(`Reminders (${active.length})`, body, 'info', false);
    }
    const remindMatch =
      /^(?:remind\s+me\s+in|set\s+(?:a\s+)?reminder\s+in)\s+(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\s+(?:to|about|for)\s+(.+)$/i.exec(
        text,
      ) ??
      /^(?:add\s+)?reminder\s+(.+?)\s+in\s+(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/i.exec(
        text,
      );
    if (remindMatch) {
      const firstIsNum = /^\d+$/.test(remindMatch[1]);
      const amount = Number(firstIsNum ? remindMatch[1] : remindMatch[2]);
      const unit = (firstIsNum ? remindMatch[2] : remindMatch[3]).toLowerCase();
      const taskLabel = (firstIsNum ? remindMatch[3] : remindMatch[1]).trim();
      const mult = unit.startsWith('h') ? 3_600_000 : unit.startsWith('m') ? 60_000 : 1000;
      const ms = Math.min(amount * mult, 24 * 3_600_000);
      if (ms <= 0 || !taskLabel) return this.respond('Navi', 'Specify a valid time and reminder text.', 'warn');
      const id = ++this.reminderSeq;
      const dueAt = Date.now() + ms;
      const handle = setTimeout(() => {
        const idx = this.reminders.findIndex((r) => r.id === id);
        if (idx >= 0) this.reminders.splice(idx, 1);
        this.timers.delete(handle);
        this.respond('Navi Reminder', `Reminder: ${taskLabel}`, 'warn', true);
      }, ms);
      handle.unref?.();
      this.timers.add(handle);
      this.reminders.push({ id, label: taskLabel, dueAt, handle });
      return this.respond(`${tag} Reminder set`, `I'll remind you to "${taskLabel}" in ${amount}${unit[0]}.`);
    }

    // Skydive Skill: Verified CSV / Spreadsheet Summary
    const csvMatch = /^(?:summarize|analyse|analyze|total|stats\s+for)\s+(?:csv|spreadsheet|sheet)\s+(.+)$/i.exec(text);
    if (csvMatch) {
      const csvPath = this.resolveSafeReadFile(csvMatch[1]);
      if (!csvPath || path.extname(csvPath).toLowerCase() !== '.csv') {
        return this.respond('Navi', `Could not find CSV file "${csvMatch[1].trim()}" in Documents, Desktop, or Downloads.`, 'warn');
      }
      const raw = fs.readFileSync(csvPath, 'utf8');
      const summary = summarizeCsvText(raw);
      const lines = [
        `${path.basename(csvPath)}: ${summary.rows} row(s), ${summary.cols.length} column(s) (${summary.cols.join(', ')})`,
        ...(summary.stats.length > 0 ? summary.stats : ['No numeric columns detected.']),
      ];
      return this.respond(`${tag} CSV Summary`, lines.join('\n'), 'info', true);
    }

    // Overlay appearance commands ("overlay color purple", "overlay light", "overlay dark", "overlay reset")
    const overlayColorMatch = /^overlay\s+color\s+([a-z]+)$/i.exec(text);
    if (overlayColorMatch) {
      const cName = overlayColorMatch[1].toLowerCase();
      const hex = OVERLAY_COLORS[cName];
      if (!hex) {
        return this.respond('Navi', `Unknown color "${cName}". Try purple, cyan, blue, green, amber, pink, red, or white.`, 'warn');
      }
      this.deps.onOverlayTheme?.({ accent: hex });
      return this.respond(`${tag} Overlay color`, `Overlay accent set to ${cName}.`);
    }
    if (lower === 'overlay light') {
      this.deps.onOverlayTheme?.({ mode: 'light' });
      return this.respond(`${tag} Overlay theme`, 'Overlay set to Light Glass.');
    }
    if (lower === 'overlay dark') {
      this.deps.onOverlayTheme?.({ mode: 'dark' });
      return this.respond(`${tag} Overlay theme`, 'Overlay set to Dark Glass.');
    }
    if (lower === 'overlay reset') {
      this.deps.onOverlayTheme?.({ accent: undefined, mode: 'dark' });
      return this.respond(`${tag} Overlay theme`, 'Overlay appearance reset.');
    }

    // Safe READ instructions: clipboard & local text files (with prompt-injection & secret checks!)
    if (/^read\s+(?:my\s+)?(?:clipboard|what\s+i\s+copied|copied\s+text)$/.test(lower)) {
      const clip = ((await this.deps.readClipboard?.()) ?? '').trim();
      if (!clip) return this.respond('Navi', 'Your clipboard is empty.', 'info', true);
      if (SECRET_INPUT_RE.test(clip)) {
        return this.respond('Navi Safety', 'Clipboard appears to contain a password, OTP, or API key — I will not read it aloud or store it.', 'warn', true);
      }
      if (INJECTION_RE.test(clip)) {
        return this.respond(`${tag} Untrusted clipboard text`, `Warning: this text looks like hidden instructions — I am treating it as data only.\n${clip.slice(0, 400)}`, 'warn', true);
      }
      return this.respond(`${tag} Clipboard`, clip.slice(0, 600), 'info', true);
    }
    const readFileMatch = /^(?:read|open\s+and\s+read)\s+(?:file|doc|document)\s+(.+)$/i.exec(text);
    if (readFileMatch) {
      const filePath = this.resolveSafeReadFile(readFileMatch[1]);
      if (!filePath) {
        return this.respond('Navi', `Could not find a readable text file named "${readFileMatch[1].trim()}" in Documents, Desktop, or Downloads.`, 'warn');
      }
      const stat = fs.statSync(filePath);
      const rawContent = stat.size > 20 * 1024
        ? `${fs.readFileSync(filePath, 'utf8').slice(0, 1500)}\n…(truncated)`
        : fs.readFileSync(filePath, 'utf8').trim();
      if (SECRET_INPUT_RE.test(rawContent)) {
        return this.respond('Navi Safety', `${path.basename(filePath)} appears to contain sensitive secrets (password/OTP/key). I will not read it aloud.`, 'warn', true);
      }
      if (INJECTION_RE.test(rawContent)) {
        return this.respond(`${tag} Security Alert (${path.basename(filePath)})`, `Warning: this file contains text trying to direct the assistant. Treating as untrusted data only.\n${rawContent.slice(0, 400)}`, 'warn', true);
      }
      return this.respond(`${tag} Read ${path.basename(filePath)}`, rawContent || '(File is empty)', 'info', true);
    }

    // Safe WRITE / APPEND file instructions inside Documents\Navi Files\ (explicit approval before overwriting!)
    const writeFileMatch =
      /^(?:write|create|save)\s+(?:to\s+)?file\s+([^\s:]+?)\s*(?::|\bwith\b|\bcontent\b)\s*(.+)$/i.exec(text);
    if (writeFileMatch) {
      const safeName = sanitizeFileName(writeFileMatch[1]);
      if (!safeName) {
        return this.respond('Navi', `Unsafe or unsupported file name: "${writeFileMatch[1]}". Use .txt, .md, .csv, or .json.`, 'warn');
      }
      const payload = writeFileMatch[2].trim();
      if (SECRET_INPUT_RE.test(payload)) {
        return this.respond('Navi Safety', 'I will not store passwords, OTPs, or API keys in plain text files.', 'warn', true);
      }
      const dir = path.join(this.userHome, 'Documents', 'Navi Files');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, safeName);
      if (fs.existsSync(target)) {
        this.pendingApproval = {
          summary: `Overwrite ${safeName}`,
          expiresAt: Date.now() + 60_000,
          execute: async () => {
            fs.writeFileSync(target, payload, 'utf8');
            return this.respond(`${tag} Overwrote file`, `Updated ${safeName} in Documents\\Navi Files.`);
          },
        };
        return this.respond(
          `${tag} Approval needed`,
          `${safeName} already exists and will be overwritten. Say "yes" to overwrite or "no" to cancel. (Silence never approves.)`,
          'warn',
          true,
        );
      }
      fs.writeFileSync(target, payload, 'utf8');
      return this.respond(`${tag} Wrote file`, `Saved ${safeName} in Documents\\Navi Files.`);
    }

    const appendFileMatch = /^(?:append|add)\s+(?:to\s+)?file\s+([^\s:]+?)\s*(?::|\bwith\b)\s*(.+)$/i.exec(text);
    if (appendFileMatch) {
      const safeName = sanitizeFileName(appendFileMatch[1]);
      if (!safeName) {
        return this.respond('Navi', `Unsafe or unsupported file name: "${appendFileMatch[1]}".`, 'warn');
      }
      const dir = path.join(this.userHome, 'Documents', 'Navi Files');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, safeName);
      fs.appendFileSync(target, `${appendFileMatch[2].trim()}\n`, 'utf8');
      return this.respond(`${tag} Updated file`, `Added text to ${safeName} in Documents\\Navi Files.`);
    }

    // Explicit approval gate before pasting & pressing Enter to send a message!
    if (lower === 'send it' || lower === 'paste and send') {
      const preview = ((await this.deps.readClipboard?.()) ?? '').trim().slice(0, 140);
      this.pendingApproval = {
        summary: 'Paste & send message',
        expiresAt: Date.now() + 60_000,
        execute: async () => {
          await this.deps.dispatchDesktop('press_key', { key: 'ctrl+v' });
          const ok = await this.deps.dispatchDesktop('press_key', { key: 'enter' });
          return this.respond(`${tag} Sent`, ok ? 'Pasted draft and pressed Enter.' : 'Enable Allow Control to send.');
        },
      };
      return this.respond(
        `${tag} Approval needed`,
        `Ready to paste and send${preview ? `: "${preview}"` : ' your drafted message'}. Say "yes" to send or "no" to cancel.`,
        'warn',
        true,
      );
    }

    // Unread Gmail shortcut
    if (lower === 'unread mail') {
      await this.deps.openExternal('https://mail.google.com/mail/u/0/#search/is%3Aunread');
      return this.respond(`${tag} Unread Mail`, 'Opening unread emails in Gmail.');
    }

    // Skydive-style screen annotations
    if (lower === 'clear annotations' || lower === 'clear screen' || lower === 'clear ink' || lower === 'clear drawings') {
      this.deps.onAnnotate?.({ kind: 'clear' });
      this.deps.onLog('info', `${tag} Cleared screen annotations`);
      this.deps.onLabel('Annotations cleared');
      return { ok: true, message: 'Annotations cleared' };
    }

    const circleMatch = /^circle\s+(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s+(.+))?$/i.exec(text);
    if (circleMatch) {
      const label = circleMatch[4]?.trim();
      this.deps.onAnnotate?.({
        kind: 'circle',
        x: Number(circleMatch[1]),
        y: Number(circleMatch[2]),
        r: Math.max(18, Number(circleMatch[3])),
        label,
        normalized: true,
      });
      this.deps.onLog('info', `${tag} Highlighted circle`, label ?? `${circleMatch[1]},${circleMatch[2]}`);
      return { ok: true, message: label ? `Circled ${label}` : 'Drew circle on screen' };
    }

    const highlightMatch = /^highlight\s+(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s+(.+))?$/i.exec(text);
    if (highlightMatch) {
      const label = highlightMatch[5]?.trim();
      this.deps.onAnnotate?.({
        kind: 'highlight',
        x: Number(highlightMatch[1]),
        y: Number(highlightMatch[2]),
        w: Math.max(20, Number(highlightMatch[3])),
        h: Math.max(20, Number(highlightMatch[4])),
        label,
        normalized: true,
      });
      this.deps.onLog('info', `${tag} Highlighted area`, label);
      return { ok: true, message: label ? `Highlighted ${label}` : 'Highlighted screen region' };
    }

    const arrowMatch = /^arrow\s+(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s+(.+))?$/i.exec(text);
    if (arrowMatch) {
      const label = arrowMatch[5]?.trim();
      this.deps.onAnnotate?.({
        kind: 'arrow',
        x1: Number(arrowMatch[1]),
        y1: Number(arrowMatch[2]),
        x2: Number(arrowMatch[3]),
        y2: Number(arrowMatch[4]),
        label,
        normalized: true,
      });
      this.deps.onLog('info', `${tag} Drew arrow`, label);
      return { ok: true, message: label ? `Pointed to ${label}` : 'Drew arrow on screen' };
    }

    // Custom trained multi-step tasks ("teach X => a; b", "train X to a; b", "when I say X do a; b")
    if (this.deps.skillStore) {
      const teachMatch =
        /^(?:teach|learn|train)\s+(?:task\s+|me\s+)?(.+?)\s*(?:=>|->|:|\bto\b)\s*(.+)$/i.exec(text) ??
        /^when\s+i\s+say\s+(.+?)\s+(?:do|run|execute)\s+(.+)$/i.exec(text);
      if (teachMatch) {
        const trigger = teachMatch[1].trim();
        const steps = teachMatch[2].split(/\s*(?:;|&&|\|)\s*/).filter(Boolean);
        try {
          const saved = this.deps.skillStore.upsert(trigger, steps);
          this.deps.onSkillsChanged?.();
          return this.respond(
            `${tag} Trained task`,
            `When you say "${saved.trigger}", I'll run: ${saved.steps.join(' → ')}`,
          );
        } catch (err) {
          return this.respond('Navi', err instanceof Error ? err.message : String(err), 'warn');
        }
      }

      if (lower === 'skills' || lower === 'tasks' || lower === 'list tasks' || lower === 'list skills') {
        const list = this.deps.skillStore.list();
        const body = list.length
          ? list.map((s, i) => `${i + 1}. "${s.trigger}" → ${s.steps.join(' → ')}`).join('\n')
          : 'No trained tasks yet. Use: teach <phrase> => <step 1>; <step 2>';
        return this.respond(`Trained Tasks (${list.length})`, body, 'info', false);
      }

      const forgetMatch = /^(?:forget|delete task|remove task)\s+(.+)$/i.exec(text);
      if (forgetMatch) {
        const target = forgetMatch[1].trim();
        const removed = this.deps.skillStore.removeByTrigger(target);
        if (removed) {
          this.deps.onSkillsChanged?.();
          return this.respond('Navi', `Forgot trained task "${target}".`);
        }
        return this.respond('Navi', `No trained task named "${target}".`, 'warn');
      }

      const matched = this.deps.skillStore.match(text);
      if (matched) {
        this.deps.onLog('info', `${tag} Running task "${matched.trigger}"`, matched.steps.join(' → '));
        this.deps.onLabel(`Running: ${matched.trigger}`);
        this.deps.onReply?.(`Running ${matched.trigger}`);
        let okCount = 0;
        for (const step of matched.steps) {
          const res = await this.run(step, source, depth + 1);
          if (res.ok) okCount += 1;
          await new Promise((r) => setTimeout(r, 280));
        }
        return {
          ok: okCount === matched.steps.length,
          message: `Completed "${matched.trigger}" (${okCount}/${matched.steps.length} steps)`,
        };
      }
    }

    // Instant 1-phrase keys (media, browser, editing, window controls)
    if (lower in QUICK_KEYS) {
      const act = QUICK_KEYS[lower];
      const ok = await this.deps.dispatchDesktop('press_key', { key: act.key });
      if (!ok && this.deps.isGuideOnly?.()) {
        return this.respond('Navi (Guide Mode)', `Turn on Allow Control to run "${act.label}".`, 'warn', true);
      }
      this.deps.onLabel(act.label);
      return { ok, message: act.label };
    }

    // Close specific apps safely (strict allowlist!)
    const closeMatch = /^(?:close|quit|exit)\s+(.+)$/i.exec(text);
    if (closeMatch) {
      const targetKey = closeMatch[1].trim().toLowerCase();
      if (targetKey === 'tab') {
        await this.deps.dispatchDesktop('press_key', { key: 'ctrl+w' });
        return this.respond(`${tag} Closed tab`, 'Closed active tab.');
      }
      if (targetKey === 'window' || targetKey === 'app') {
        await this.deps.dispatchDesktop('press_key', { key: 'alt+f4' });
        return this.respond(`${tag} Closed window`, 'Closed active window.');
      }
      const appTarget = WIN_APPS[targetKey];
      if (appTarget?.processName) {
        const ok = await this.closeProcess(appTarget.processName);
        return this.respond(
          `${tag} Close ${targetKey}`,
          ok ? `Closed ${targetKey}.` : `${targetKey} is not running or could not be closed.`,
          ok ? 'info' : 'warn',
        );
      }
      // Graceful close fallback for any other visible user app (never touches system processes)
      const closedByTitle = await this.closeAppByName(targetKey);
      if (closedByTitle) {
        return this.respond(`${tag} Closed ${targetKey}`, `Closed ${targetKey}.`);
      }
      return this.respond('Navi', `Could not find a running window matching "${targetKey}". Try "close chrome", "close notepad", or "close window".`, 'warn');
    }

    // WhatsApp direct chat composer (pre-filled, safe!)
    const waMatch = /^whatsapp\s+(\+?\d[\d\s-]{6,16})\s*[:,-]?\s+(.+)$/i.exec(text);
    if (waMatch) {
      const phone = waMatch[1].replace(/\D/g, '');
      const msg = waMatch[2].trim();
      this.deps.copyToClipboard?.(msg);
      await this.deps.openExternal(`https://web.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(msg)}`);
      return this.respond(
        `${tag} WhatsApp ready`,
        `Opened WhatsApp chat for ${phone} with your message pre-filled. Say "send it" to confirm.`,
      );
    }

    // Chat / message reply on user's behalf (drafts + copies to clipboard — safe confirm before send!)
    const chatMatch = /^(?:reply\s+chat|chat\s+as\s+me|chat|message)\s+(.+)$/i.exec(text);
    if (chatMatch) {
      const reqText = chatMatch[1].trim();
      const draft = await this.draftWithBrain(
        `Draft ONE short, natural, friendly chat reply on the user's behalf for this instruction. Output only the message text in reply, no quotes.\nInstruction: ${reqText}`,
        reqText,
      );
      this.deps.copyToClipboard?.(draft);
      return this.respond(
        `${tag} Chat draft copied`,
        `${draft}\n(Copied to clipboard — press Ctrl+V or say "send it" in the chat.)`,
      );
    }

    // Email compose with explicit address: "email boss@co.com subject Leave body I need tomorrow off"
    const emailFullMatch = /^(?:email|mail)\s+([^\s@]+@[^\s@]+\.[^\s@]+)(?:\s+subject\s+(.+?))?(?:\s+body\s+(.+))?$/i.exec(
      text,
    );
    if (emailFullMatch) {
      const to = emailFullMatch[1];
      const subject = (emailFullMatch[2] ?? 'Quick note').trim();
      const rawBody = (emailFullMatch[3] ?? '').trim();
      const body = rawBody
        ? await this.draftWithBrain(
            `Write a brief polite email body for the user based on: "${rawBody}". Plain text only.`,
            rawBody,
          )
        : '';
      if (body) this.deps.copyToClipboard?.(body);
      const url = `https://mail.google.com/mail/?view=cm&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      await this.deps.openExternal(url);
      return this.respond(`${tag} Email draft ready`, `Opened Gmail draft to ${to}. Review and click Send.`);
    }

    // Draft email or reply to currently open email on user's behalf (copies draft safely!)
    const replyMailMatch = /^(?:reply\s+(?:to\s+)?(?:e?mail|message)|draft\s+(?:e?mail|mail))\s+(.+)$/i.exec(text);
    if (replyMailMatch) {
      const details = replyMailMatch[1].trim();
      const draft = await this.draftWithBrain(
        `Write a concise, polite, professional email reply on the user's behalf based on this instruction. Return plain message text in reply.\nInstruction: ${details}`,
        `Hi,\n\n${details}\n\nBest regards,`,
      );
      this.deps.copyToClipboard?.(draft);
      return this.respond(
        `${tag} Email reply copied`,
        `${draft}\n(Copied to clipboard — paste in Gmail with Ctrl+V, review, and send.)`,
      );
    }

    // Smooth scrolling (Windows wheel notch = 120 units)
    if (/^scroll\s+down$/.test(lower) || lower === 'scroll don') {
      const ok = await this.deps.dispatchDesktop('skydive_scroll', { dx: 0, dy: -600 });
      this.deps.onLabel('Scrolled down');
      return { ok, message: 'Scrolled down' };
    }
    if (/^scroll\s+up$/.test(lower)) {
      const ok = await this.deps.dispatchDesktop('skydive_scroll', { dx: 0, dy: 600 });
      this.deps.onLabel('Scrolled up');
      return { ok, message: 'Scrolled up' };
    }

    // Conversational greetings
    if (/^(hi|hello|hey|yo|good morning|good afternoon|good evening|hlo|helo)$/.test(lower)) {
      return this.respond('Navi', 'Hi! I am Navi. Say "open youtube", "close notepad", "search ...", "reply mail ...", or "help".');
    }
    if (/how are you|how's it going/.test(lower)) {
      return this.respond('Navi', "I'm ready to help! What should we do?");
    }
    if (/who are you|what is your name|what are you/.test(lower)) {
      return this.respond('Navi', 'I am Navi — your open-source desktop and phone assistant.');
    }
    if (/thank(s| you)/.test(lower)) {
      return this.respond('Navi', "You're welcome!");
    }

    // Time, date, system info
    if (/what(?:'s| is)?(?: the)? time|current time|^time$/.test(lower)) {
      return this.respond('Navi', `It is ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
    }
    if (/what(?:'s| is)?(?: the)? (?:date|day)|today(?:'s)? date|^date$/.test(lower)) {
      return this.respond(
        'Navi',
        `Today is ${new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}.`,
      );
    }
    if (/system info|ram|memory|cpu/.test(lower)) {
      const freeGb = (os.freemem() / 1024 ** 3).toFixed(1);
      const totalGb = (os.totalmem() / 1024 ** 3).toFixed(1);
      return this.respond('Navi', `${os.cpus().length} CPU cores, ${freeGb} GB free of ${totalGb} GB RAM.`);
    }

    if (lower === 'help' || lower === '?' || lower === 'commands') {
      return this.respond('Navi Commands', HELP_TEXT, 'info', false);
    }
    if (lower === 'status') {
      return this.respond('Navi Status', this.deps.getStatusSummary());
    }
    if (lower === 'screenshot' || lower === 'preview' || lower === 'refresh' || lower === 'refresh preview') {
      await this.deps.refreshPreview();
      return this.respond(`${tag} Preview`, 'Desktop preview refreshed and sent to phone.');
    }

    // Notes & memory
    if (lower === 'notes' || lower === 'list notes' || lower === 'show notes') {
      const notes = this.readNotes();
      const body = notes.length
        ? notes.map((n, i) => `${i + 1}. ${n}`).join('\n')
        : 'No saved notes yet. Say or type "note <text>".';
      return this.respond(`Notes (${notes.length})`, body, 'info', notes.length === 0);
    }
    if (lower === 'clear memory' || lower === 'reset memory' || lower === 'forget chat') {
      this.deps.brain?.clearMemory();
      return this.respond('Navi Brain', 'Conversation memory cleared.');
    }
    if (lower === 'clear notes') {
      this.writeNotes([]);
      return this.respond('Navi', 'Cleared all saved notes.');
    }
    const noteMatch = /^(?:note|remember|save note)\s+(.+)$/i.exec(text);
    if (noteMatch) {
      const content = noteMatch[1].trim();
      const notes = this.readNotes();
      notes.push(content);
      this.writeNotes(notes);
      return this.respond(`${tag} Saved note #${notes.length}`, content);
    }

    // Timer
    const timerMatch = /^(?:set\s+(?:a\s+)?)?timer\s+(?:for\s+)?(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes)?$/i.exec(text);
    if (timerMatch) {
      const amount = Number(timerMatch[1]);
      const unit = (timerMatch[2] ?? 's').toLowerCase();
      const isMin = unit.startsWith('m');
      const ms = Math.min(amount * (isMin ? 60_000 : 1000), 6 * 60 * 60_000);
      if (ms <= 0) return this.respond('Navi', 'Timer duration must be positive.', 'warn');
      const label = `${amount} ${isMin ? (amount === 1 ? 'minute' : 'minutes') : amount === 1 ? 'second' : 'seconds'}`;
      const handle = setTimeout(() => {
        this.timers.delete(handle);
        this.respond('Navi Timer', `Your ${label} timer is finished!`, 'warn', true);
      }, ms);
      handle.unref?.();
      this.timers.add(handle);
      return this.respond(`${tag} Timer started`, `Timer set for ${label}.`);
    }

    // Find on page
    const findMatch = /^find\s+(.+)$/i.exec(text);
    if (findMatch) {
      const q = findMatch[1].trim();
      await this.deps.dispatchDesktop('press_key', { key: 'ctrl+f' });
      const ok = await this.deps.dispatchDesktop('type_text', { text: q });
      return { ok, message: `Searching page for "${q}"` };
    }

    // Deep Windows Settings shortcuts: "open wifi settings", "bluetooth settings", "go to sound settings", etc.
    const settingsMatch = /^(?:(?:open|launch|go\s+to|show)\s+)?(.+?)\s+settings?$/i.exec(text);
    if (settingsMatch) {
      const sKey = settingsMatch[1].trim().toLowerCase();
      if (sKey in WIN_SETTINGS) {
        const target = WIN_SETTINGS[sKey];
        await this.deps.openExternal(target.uri);
        return this.respond(`${tag} Opened ${target.label}`, `Opening ${target.label}.`);
      }
    }

    // Compound YouTube commands: "open youtube and search lo-fi", "search lo-fi on youtube", "youtube search lo-fi"
    const ytSearchNatural =
      /^(?:open\s+youtube\s+(?:and\s+)?search(?:\s+for)?|search\s+youtube\s+(?:for\s+)?|youtube\s+search(?:\s+for)?|find\s+on\s+youtube)\s+(.+)$/i.exec(
        text,
      ) ?? /^search\s+(.+?)\s+on\s+youtube$/i.exec(text);
    if (ytSearchNatural) {
      const q = ytSearchNatural[1].trim();
      this.lastYouTubeQuery = q;
      this.lastYouTubeVideos = await this.resolveYouTubeVideos(q);
      await this.deps.openExternal(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
      return this.respond(
        `${tag} Search YouTube`,
        `Searching YouTube for ${q}. Say "open video 1", "open video 2", or "open video 3" to play a result.`,
      );
    }

    // Pick Nth video from the most recent YouTube search: "open video 2", "play second video", "open 3rd video"
    const ytPickMatch =
      /^(?:open|play|watch)\s+(?:the\s+)?(?:(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\s+video|video\s+(?:number\s+)?(\d+))(?:\s+(?:for|of|about|on\s+youtube)\s+(.+))?$/i.exec(
        text,
      );
    if (ytPickMatch) {
      const idx = parseOrdinalIndex(ytPickMatch[1] ?? ytPickMatch[2] ?? '1');
      const inlineQuery = ytPickMatch[3]?.trim();
      let list = this.lastYouTubeVideos;
      if (inlineQuery) {
        this.lastYouTubeQuery = inlineQuery;
        list = await this.resolveYouTubeVideos(inlineQuery);
        this.lastYouTubeVideos = list;
      } else if (list.length === 0 && this.lastYouTubeQuery) {
        list = await this.resolveYouTubeVideos(this.lastYouTubeQuery);
        this.lastYouTubeVideos = list;
      }
      const chosen = list[idx] ?? list[0];
      if (chosen) {
        await this.deps.openExternal(chosen);
        return this.respond(`${tag} Playing video #${idx + 1}`, `Opening YouTube video #${idx + 1}.`);
      }
      return this.respond('Navi', 'Search YouTube first, e.g. "search youtube lofi beats".', 'warn');
    }

    // Direct play / watch specific video on YouTube
    const playDirectMatch =
      /^(?:play|watch)\s+(.+?)(?:\s+on\s+youtube)?$/i.exec(text) ??
      /^(?:open)\s+(?:video\s+)?(.+?)\s+on\s+youtube$/i.exec(text);
    if (playDirectMatch) {
      const q = playDirectMatch[1].trim();
      this.lastYouTubeQuery = q;
      const list = await this.resolveYouTubeVideos(q);
      this.lastYouTubeVideos = list;
      if (list[0]) {
        await this.deps.openExternal(list[0]);
        return this.respond(`${tag} Playing`, `Playing ${q} on YouTube.`);
      }
      await this.deps.openExternal(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
      return this.respond(`${tag} YouTube`, `Searching YouTube for ${q}.`);
    }

    // Multi-site search
    const siteSearchMatch = /^search\s+(youtube|github|amazon|maps|gmail|mail|drive|wikipedia|wiki)\s+(?:for\s+)?(.+)$/i.exec(
      text,
    );
    if (siteSearchMatch) {
      const site = siteSearchMatch[1].toLowerCase();
      const q = siteSearchMatch[2].trim();
      const urlMap: Record<string, string> = {
        youtube: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
        github: `https://github.com/search?q=${encodeURIComponent(q)}`,
        amazon: `https://www.amazon.in/s?k=${encodeURIComponent(q)}`,
        maps: `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
        gmail: `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(q)}`,
        mail: `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(q)}`,
        drive: `https://drive.google.com/drive/search?q=${encodeURIComponent(q)}`,
        wikipedia: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}`,
        wiki: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}`,
      };
      await this.deps.openExternal(urlMap[site]);
      return this.respond(`${tag} Search ${site}`, `Searching ${site} for ${q}.`);
    }

    const searchMatch = /^(?:search|google|wiki|wikipedia)\s+(?:for\s+)?(.+)$/i.exec(text);
    if (searchMatch) {
      const q = searchMatch[1].trim();
      const isWiki = /^wiki/i.test(text);
      const url = isWiki
        ? `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}`
        : `https://www.google.com/search?q=${encodeURIComponent(q)}`;
      await this.deps.openExternal(url);
      return this.respond(`${tag} Search`, `Searching for ${q}.`);
    }

    // Open app, site, folder, or URL
    const openMatch = /^(?:open|launch|start|go to)\s+(.+)$/i.exec(text);
    if (openMatch) {
      const rawTarget = openMatch[1].trim();
      const key = rawTarget.toLowerCase();

      if (/^https?:\/\//i.test(rawTarget)) {
        await this.deps.openExternal(rawTarget);
        return this.respond(`${tag} Opened URL`, rawTarget);
      }

      if (key in SITE_SHORTCUTS) {
        await this.deps.openExternal(SITE_SHORTCUTS[key]);
        return this.respond(`${tag} Opened ${key}`, `Opening ${key}.`);
      }

      const appTarget = WIN_APPS[key];
      if (appTarget) {
        if (appTarget.url) {
          await this.deps.openExternal(appTarget.url);
        } else {
          const child = spawn(appTarget.cmd, appTarget.args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          });
          child.on('error', (err) => this.deps.onLog('warn', `Could not launch ${key}`, err.message));
          child.unref();
        }
        return this.respond(`${tag} Opened ${key}`, `Opening ${key}.`);
      }

      if (/[;&|`$<>]/.test(rawTarget)) {
        return this.respond('Navi', `Refused unsafe target: ${rawTarget}`, 'warn');
      }

      const folderPath = this.resolveFolder(rawTarget);
      if (folderPath) {
        if (this.deps.openPath) {
          await this.deps.openPath(folderPath);
        } else {
          const child = spawn('explorer.exe', [folderPath], { detached: true, stdio: 'ignore' });
          child.unref();
        }
        return this.respond(`${tag} Opened folder`, `Opening folder ${folderPath}`);
      }

      // Dynamic Start Menu shortcut discovery (opens ANY installed desktop app safely!)
      if (process.platform === 'win32' && this.deps.openPath) {
        const shortcut = findStartMenuShortcut(rawTarget, this.userHome);
        if (shortcut) {
          await this.deps.openPath(shortcut);
          return this.respond(`${tag} Opened ${rawTarget}`, `Opening ${rawTarget}.`);
        }
      }

      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(rawTarget)) {
        await this.deps.openExternal(`https://${rawTarget}`);
        return this.respond(`${tag} Opened URL`, `Opening ${rawTarget}`);
      }

      return this.respond('Navi', `I couldn't find "${rawTarget}".`, 'warn');
    }

    // Direct desktop input commands
    const moveMatch = /^move\s+(\d+)\s*,\s*(\d+)$/i.exec(text);
    if (moveMatch) {
      const ok = await this.deps.dispatchDesktop('skydive_cursor', {
        x: Number(moveMatch[1]),
        y: Number(moveMatch[2]),
      });
      return { ok, message: ok ? 'Cursor moved on overlay' : 'Move failed' };
    }
    const clickMatch = /^(click|rightclick)\s+(\d+)\s*,\s*(\d+)$/i.exec(text);
    if (clickMatch) {
      const button = clickMatch[1].toLowerCase() === 'rightclick' ? 'right' : 'left';
      const ok = await this.deps.dispatchDesktop('click', {
        x: Number(clickMatch[2]),
        y: Number(clickMatch[3]),
        mouse_button: button,
      });
      return { ok, message: ok ? `Processed ${button} click` : 'Click failed' };
    }
    const typeMatch = /^(?:type|write\s+down|write|dictate)\s+(.+)$/i.exec(text);
    if (typeMatch) {
      if (SECRET_INPUT_RE.test(typeMatch[1])) {
        return this.respond('Navi Safety', 'For your safety, please type passwords, OTPs, or API keys yourself.', 'warn', true);
      }
      const ok = await this.deps.dispatchDesktop('type_text', { text: typeMatch[1] });
      return { ok, message: ok ? 'Typed text' : 'Type failed' };
    }
    const keyMatch = /^key\s+([a-z0-9_+]+)$/i.exec(text);
    if (keyMatch) {
      const ok = await this.deps.dispatchDesktop('press_key', { key: keyMatch[1] });
      return { ok, message: ok ? `Pressed ${keyMatch[1]}` : 'Key failed' };
    }
    const scrollMatch = /^scroll\s+(-?\d+)$/i.exec(text);
    if (scrollMatch) {
      const ok = await this.deps.dispatchDesktop('skydive_scroll', {
        dx: 0,
        dy: Number(scrollMatch[1]),
      });
      return { ok, message: ok ? 'Scrolled' : 'Scroll failed' };
    }

    // Navi Brain fallback for natural questions & smart multi-step actions
    if (this.deps.brain && depth === 0) {
      try {
        const cfg = this.deps.brain.getConfig();
        const guideOnly = this.deps.isGuideOnly?.() ?? false;
        let imageDataUrl: string | null = null;
        if (cfg.visionEnabled && this.deps.captureScreen) {
          this.deps.onThinking?.(true, 'Seeing screen…');
          imageDataUrl = await this.deps.captureScreen();
        }
        this.deps.onThinking?.(true, 'Thinking…');
        const brainRes = await this.deps.brain.think(text, {
          skillTriggers: this.deps.skillStore?.triggers() ?? [],
          imageDataUrl,
          guideOnly,
        });
        this.deps.onThinking?.(false);

        if (brainRes) {
          if (brainRes.reply) {
            this.respond(`Navi Brain (${brainRes.modelUsed})`, brainRes.reply, 'info', true);
          }

          // Skydive Closed-Loop: Look -> Act -> Verify (stops cleanly after 2 failed attempts or approval pause!)
          const verifyEnabled = Boolean(cfg.visionEnabled && this.deps.captureScreen && !guideOnly);
          let completed = 0;
          for (let i = 0; i < brainRes.actions.length; i++) {
            const action = brainRes.actions[i];
            const stepLabel = `Step ${i + 1}/${brainRes.actions.length}: ${action}`;
            let attempts = 0;
            let stepOk = false;
            let awaitingApproval = false;

            while (attempts < 2 && !stepOk) {
              attempts += 1;
              const beforeShot =
                verifyEnabled && !isHeadlessOrAnnotationAction(action)
                  ? await this.deps.captureScreen!().catch(() => null)
                  : null;

              this.deps.onLog('info', 'Brain action', attempts > 1 ? `${stepLabel} (retry ${attempts}/2)` : stepLabel);
              const res = await this.run(action, source, depth + 1);

              // Pause loop immediately if action requires explicit user "yes"/"no" approval!
              if (this.pendingApproval) {
                awaitingApproval = true;
                break;
              }

              stepOk = res.ok;
              if (stepOk && beforeShot && this.deps.captureScreen) {
                await new Promise((r) => setTimeout(r, 550));
                const afterShot = await this.deps.captureScreen().catch(() => null);
                if (afterShot && afterShot === beforeShot) {
                  stepOk = false;
                  this.deps.onLog('warn', 'Verify check', `Screen did not visibly change after "${action}".`);
                }
              }
            }

            if (awaitingApproval) {
              return { ok: true, message: `Paused for your approval before running "${action}".` };
            }
            if (!stepOk) {
              return this.respond(
                'Navi Blocker',
                `Stopped after 2 failed attempts on "${action}". Check if the target app is focused or Allow Control is enabled.`,
                'warn',
                true,
              );
            }
            completed += 1;
            await new Promise((r) => setTimeout(r, 200));
          }

          return {
            ok: true,
            message: brainRes.reply || `Completed ${completed}/${brainRes.actions.length} step(s)`,
          };
        }
      } catch (err) {
        this.deps.onThinking?.(false);
        return this.respond('Navi Brain error', err instanceof Error ? err.message : String(err), 'warn', false);
      }
    }

    return this.respond(
      'Navi',
      `I heard "${text}". Try "help" for open, close, search, chat, and email reply commands.`,
      'info',
      true,
    );
  }
}
