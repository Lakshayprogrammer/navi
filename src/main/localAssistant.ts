import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LogLevel } from './types';

export interface LocalAssistantDeps {
  notesPath: string;
  userHome?: string;
  ollamaUrl?: string;
  openExternal: (url: string) => Promise<void>;
  openPath?: (targetPath: string) => Promise<string>;
  refreshPreview: () => Promise<void>;
  dispatchDesktop: (method: string, params: Record<string, unknown>) => Promise<boolean>;
  onLabel: (text: string) => void;
  onReply?: (text: string) => void;
  onLog: (level: LogLevel, title: string, detail?: string) => void;
  getStatusSummary: () => string;
}

export interface LocalCommandResult {
  ok: boolean;
  message: string;
}

interface AppTarget {
  cmd: string;
  args: string[];
  url?: string;
}

const WIN_APPS: Record<string, AppTarget> = {
  notepad: { cmd: 'notepad.exe', args: [] },
  calculator: { cmd: 'calc.exe', args: [] },
  calc: { cmd: 'calc.exe', args: [] },
  explorer: { cmd: 'explorer.exe', args: [] },
  'file explorer': { cmd: 'explorer.exe', args: [] },
  files: { cmd: 'explorer.exe', args: [] },
  paint: { cmd: 'mspaint.exe', args: [] },
  taskmgr: { cmd: 'taskmgr.exe', args: [] },
  'task manager': { cmd: 'taskmgr.exe', args: [] },
  terminal: { cmd: 'wt.exe', args: [] },
  powershell: { cmd: 'powershell.exe', args: ['-NoExit'] },
  cmd: { cmd: 'cmd.exe', args: [] },
  settings: { cmd: '', args: [], url: 'ms-settings:' },
  vscode: { cmd: 'code', args: [] },
  'vs code': { cmd: 'code', args: [] },
  code: { cmd: 'code', args: [] },
  chrome: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'chrome'] },
  edge: { cmd: 'cmd.exe', args: ['/c', 'start', '', 'msedge'] },
};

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
  'hello / hi / time / date / status / help',
  'open <app | site | folder | url>  (e.g. open youtube, open navi folder, open downloads, open notepad)',
  'search <query>  |  play <song/video>',
  'note <text>  |  notes  |  clear notes',
  'timer <N>s | <N>m',
  'screenshot / preview',
  'move <x>,<y> | click <x>,<y> | rightclick <x>,<y> | type <text> | key <combo> | scroll <dy>',
].join('\n');

export class LocalAssistant {
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly userHome: string;
  private readonly ollamaUrl: string;

  constructor(private readonly deps: LocalAssistantDeps) {
    this.userHome = deps.userHome ?? os.homedir();
    this.ollamaUrl = deps.ollamaUrl ?? 'http://127.0.0.1:11434';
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
    if (clean in known && fs.existsSync(known[clean])) {
      return known[clean];
    }

    // Look for a matching folder inside Desktop, Documents, Downloads, or Home
    const roots = [known.desktop, known.documents, known.downloads, this.userHome];
    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      const direct = path.join(root, clean);
      if (fs.existsSync(direct) && fs.statSync(direct).isDirectory()) {
        return direct;
      }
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

  private async tryOllama(prompt: string): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const tagsRes = await fetch(`${this.ollamaUrl}/api/tags`, { signal: controller.signal });
      if (!tagsRes.ok) return null;
      const tags = (await tagsRes.json()) as { models?: Array<{ name?: string }> };
      const model = tags.models?.[0]?.name;
      if (!model) return null;

      const genRes = await fetch(`${this.ollamaUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: `You are Navi, a concise helpful desktop & phone work assistant. Reply in 1-2 short sentences.\nUser: ${prompt}\nNavi:`,
          stream: false,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!genRes.ok) return null;
      const data = (await genRes.json()) as { response?: string };
      return data.response?.trim() || null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  async run(rawText: string, source: 'phone' | 'desktop'): Promise<LocalCommandResult> {
    const text = rawText.replace(/^(?:hey\s+navi|ok\s+navi|navi)[,:\s]+/i, '').trim();
    if (!text) return { ok: false, message: 'Empty command.' };

    const lower = text.toLowerCase();
    const tag = source === 'phone' ? '[Phone]' : '[Desktop]';

    // Conversational greetings & identity
    if (/^(hi|hello|hey|yo|good morning|good afternoon|good evening|hlo|helo)[!.\s]*$/.test(lower)) {
      return this.respond(
        'Navi',
        'Hi! I am Navi, your local desktop and phone assistant. Try saying "open youtube", "open navi folder", "what time is it", or "help".',
      );
    }
    if (/how are you|how's it going/.test(lower)) {
      return this.respond('Navi', "I'm ready to help! What should we open or work on?");
    }
    if (/who are you|what is your name|what are you/.test(lower)) {
      return this.respond(
        'Navi',
        'I am Navi — your open-source assistant for desktop and phone. No sign-in required.',
      );
    }
    if (/thank(s| you)/.test(lower)) {
      return this.respond('Navi', "You're welcome! Let me know if you need anything else.");
    }

    // Time & date
    if (/what(?:'s| is)?(?: the)? time|current time|^time$/.test(lower)) {
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return this.respond('Navi', `It is ${now}.`);
    }
    if (/what(?:'s| is)?(?: the)? (?:date|day)|today(?:'s)? date|^date$/.test(lower)) {
      const today = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
      return this.respond('Navi', `Today is ${today}.`);
    }

    // System info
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

    if (lower === 'screenshot' || lower === 'preview' || lower === 'refresh') {
      await this.deps.refreshPreview();
      return this.respond(`${tag} Preview`, 'Desktop preview refreshed and sent to phone.');
    }

    // Notes
    if (lower === 'notes' || lower === 'list notes' || lower === 'show notes') {
      const notes = this.readNotes();
      const body = notes.length
        ? notes.map((n, i) => `${i + 1}. ${n}`).join('\n')
        : 'No saved notes yet. Say or type "note <text>".';
      return this.respond(`Notes (${notes.length})`, body, 'info', notes.length === 0);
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

    // Play on YouTube
    const playMatch = /^play\s+(.+)$/i.exec(text);
    if (playMatch) {
      const q = playMatch[1].trim();
      const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
      await this.deps.openExternal(url);
      return this.respond(`${tag} YouTube`, `Searching YouTube for ${q}.`);
    }

    // Web search
    const searchMatch = /^(?:search|google|find)\s+(?:for\s+)?(.+)$/i.exec(text);
    if (searchMatch) {
      const q = searchMatch[1].trim();
      const url = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
      await this.deps.openExternal(url);
      return this.respond(`${tag} Web Search`, `Searching Google for ${q}.`);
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
        const url = SITE_SHORTCUTS[key];
        await this.deps.openExternal(url);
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
          child.on('error', (err) => {
            this.deps.onLog('warn', `Could not launch ${key}`, err.message);
          });
          child.unref();
        }
        return this.respond(`${tag} Opened ${key}`, `Opening ${key}.`);
      }

      // Reject shell metacharacters before resolving folders/URLs
      if (/[;&|`$<>]/.test(rawTarget)) {
        return this.respond('Navi', `Refused unsafe target: ${rawTarget}`, 'warn');
      }

      // Check local folders (e.g., "open navi folder", "open desktop", "open downloads")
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

      // Domain-like target
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(rawTarget)) {
        const url = `https://${rawTarget}`;
        await this.deps.openExternal(url);
        return this.respond(`${tag} Opened URL`, `Opening ${rawTarget}`);
      }

      return this.respond('Navi', `I couldn't find an app, folder, or site called "${rawTarget}".`, 'warn');
    }

    // Direct desktop automation commands (still gated by read-only mode in DesktopAdapter!)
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

    const typeMatch = /^type\s+(.+)$/i.exec(text);
    if (typeMatch) {
      const ok = await this.deps.dispatchDesktop('type_text', { text: typeMatch[1] });
      return { ok, message: ok ? 'Processed text input' : 'Type failed' };
    }

    const keyMatch = /^key\s+([a-z0-9_+]+)$/i.exec(text);
    if (keyMatch) {
      const ok = await this.deps.dispatchDesktop('press_key', { key: keyMatch[1] });
      return { ok, message: ok ? `Processed key ${keyMatch[1]}` : 'Key failed' };
    }

    const scrollMatch = /^scroll\s+(-?\d+)$/i.exec(text);
    if (scrollMatch) {
      const ok = await this.deps.dispatchDesktop('skydive_scroll', {
        x: 640,
        y: 360,
        dx: 0,
        dy: Number(scrollMatch[1]),
      });
      return { ok, message: ok ? 'Processed scroll' : 'Scroll failed' };
    }

    // Optional local AI via Ollama (100% offline, zero sign-in)
    const aiReply = await this.tryOllama(text);
    if (aiReply) {
      return this.respond('Navi AI', aiReply, 'info', true);
    }

    return this.respond(
      'Navi',
      `I heard "${text}". Type "help" for built-in commands, or start Ollama locally for open-ended AI answers.`,
      'info',
      true,
    );
  }
}
