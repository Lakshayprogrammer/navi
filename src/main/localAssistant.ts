import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NaviBrain } from './brain';
import { SkillStore } from './skillStore';
import type { LogLevel, OverlayAnnotation } from './types';

export interface LocalAssistantDeps {
  notesPath: string;
  skillStore?: SkillStore;
  brain?: NaviBrain;
  userHome?: string;
  ollamaUrl?: string;
  resolveYouTubeVideo?: (query: string) => Promise<string | null>;
  captureScreen?: () => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
  openPath?: (targetPath: string) => Promise<string>;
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
  'Train Navi: teach <trigger> => <step 1>; <step 2>  |  tasks / skills  |  forget <trigger>',
  'Apps/Sites/Folders: open youtube | open navi folder | open downloads | open notepad',
  'Media: play <song> | pause | resume | next song | volume up/down | mute audio | fullscreen',
  'Browser: new tab | close tab | next tab | refresh page | go back | scroll down/up | find <text>',
  'Editing/Windows: copy | paste | cut | undo | redo | select all | save | enter | switch window | show desktop | minimize | maximize | close window',
  'Work: search <query> | note <text> | notes | timer <N>s/<N>m | screenshot | status | time | date',
].join('\n');

// Instant 1-phrase voice/text actions -> Windows keyboard/media/scroll dispatch
const QUICK_KEYS: Record<string, { key: string; label: string }> = {
  pause: { key: 'media_play_pause', label: 'Play / Pause' },
  resume: { key: 'media_play_pause', label: 'Play / Pause' },
  'pause video': { key: 'media_play_pause', label: 'Play / Pause' },
  'resume video': { key: 'media_play_pause', label: 'Play / Pause' },
  'play pause': { key: 'media_play_pause', label: 'Play / Pause' },
  'next song': { key: 'media_next', label: 'Next track' },
  'next video': { key: 'media_next', label: 'Next track' },
  'next track': { key: 'media_next', label: 'Next track' },
  'previous song': { key: 'media_prev', label: 'Previous track' },
  'previous video': { key: 'media_prev', label: 'Previous track' },
  'prev song': { key: 'media_prev', label: 'Previous track' },
  'volume up': { key: 'volume_up', label: 'Volume up' },
  louder: { key: 'volume_up', label: 'Volume up' },
  'volume down': { key: 'volume_down', label: 'Volume down' },
  quieter: { key: 'volume_down', label: 'Volume down' },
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

async function fetchFirstYouTubeVideoUrl(query: string): Promise<string | null> {
  try {
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    const res = await fetch(searchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const html = await res.text();
    // Match videoRenderer videoId (11-char ID) inside YouTube's initial results payload
    const match = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"/.exec(html);
    if (match?.[1]) {
      return `https://www.youtube.com/watch?v=${match[1]}&autoplay=1`;
    }
    const fallback = /"videoId":"([A-Za-z0-9_-]{11})"/.exec(html);
    return fallback?.[1] ? `https://www.youtube.com/watch?v=${fallback[1]}&autoplay=1` : null;
  } catch {
    return null;
  }
}

export class LocalAssistant {
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly userHome: string;
  private readonly ollamaUrl: string;
  private readonly resolveYouTubeVideo: (query: string) => Promise<string | null>;

  constructor(private readonly deps: LocalAssistantDeps) {
    this.userHome = deps.userHome ?? os.homedir();
    this.ollamaUrl = deps.ollamaUrl ?? 'http://127.0.0.1:11434';
    this.resolveYouTubeVideo = deps.resolveYouTubeVideo ?? fetchFirstYouTubeVideoUrl;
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
    const timer = setTimeout(() => controller.abort(), 3000);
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

  async run(rawText: string, source: 'phone' | 'desktop', depth = 0): Promise<LocalCommandResult> {
    const cleanedRaw = rawText.trim().replace(/[.!?]+$/, '').trim();
    const cleanedLower = cleanedRaw.toLowerCase();

    // Standalone wake-word / greeting ("navi", "hay navi", "hey navi", "ok navi", "hello navi", etc.)
    if (
      /^(?:(?:hey|hay|hi|hello|helo|hlo|ok|okay|yo|listen|wake\s+up|good\s+(?:morning|afternoon|evening))\s+)?navi$/.test(
        cleanedLower,
      ) ||
      /^are\s+you\s+there(?:\s+navi)?$/.test(cleanedLower)
    ) {
      if (depth === 0) this.deps.onInterrupt?.();
      return this.respond('Navi', "Yes, I'm listening! What can I do for you?", 'info', true);
    }

    const text = cleanedRaw
      .replace(
        /^(?:(?:hey|hay|ok|okay|hello|hi|helo|hlo|yo|listen|wake\s+up|good\s+(?:morning|afternoon|evening))\s+)?navi[,:\s]+/i,
        '',
      )
      .replace(/\s+(?:please|for me)[.!?]*$/i, '')
      .replace(/[.!?]+$/, '')
      .trim();
    if (!text) return { ok: false, message: 'Empty command.' };
    if (depth > 3) return this.respond('Navi', 'Stopped recursive task loop.', 'warn');

    const lower = text.toLowerCase();
    const tag = source === 'phone' ? '[Phone]' : '[Desktop]';

    // Interrupt previous speech immediately on any new top-level command (Skydive barge-in!)
    if (depth === 0) {
      this.deps.onInterrupt?.();
    }

    // Skydive-style screen annotations (always safe, display-only!)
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

    // Teach / list / forget custom multi-step tasks
    if (this.deps.skillStore) {
      const teachMatch = /^(?:teach|train)\s+(.+?)\s*(?:=>|->|:)\s*(.+)$/i.exec(text);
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

      // Execute matching custom trained task!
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

    // Instant 1-phrase desktop/browser/media actions (respecting read-only toggle!)
    if (lower in QUICK_KEYS) {
      const act = QUICK_KEYS[lower];
      const ok = await this.deps.dispatchDesktop('press_key', { key: act.key });
      this.deps.onLabel(act.label);
      return { ok, message: act.label };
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

    // Conversational greetings & identity
    if (/^(hi|hello|hey|yo|good morning|good afternoon|good evening|hlo|helo)$/.test(lower)) {
      return this.respond('Navi', 'Hi! I am Navi. Try "play ...", "scroll down", "new tab", "open navi folder", or "help".');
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

    // Time & date
    if (/what(?:'s| is)?(?: the)? time|current time|^time$/.test(lower)) {
      return this.respond('Navi', `It is ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
    }
    if (/what(?:'s| is)?(?: the)? (?:date|day)|today(?:'s)? date|^date$/.test(lower)) {
      return this.respond(
        'Navi',
        `Today is ${new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}.`,
      );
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

    if (lower === 'screenshot' || lower === 'preview' || lower === 'refresh' || lower === 'refresh preview') {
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

    // Find on page (Ctrl+F + type query)
    const findMatch = /^find\s+(.+)$/i.exec(text);
    if (findMatch) {
      const q = findMatch[1].trim();
      await this.deps.dispatchDesktop('press_key', { key: 'ctrl+f' });
      const ok = await this.deps.dispatchDesktop('type_text', { text: q });
      return { ok, message: `Searching page for "${q}"` };
    }

    // Play on YouTube — auto-resolves the #1 video so it plays directly!
    const playMatch = /^play\s+(.+)$/i.exec(text);
    if (playMatch) {
      const q = playMatch[1].trim();
      const watchUrl = await this.resolveYouTubeVideo(q);
      if (watchUrl) {
        await this.deps.openExternal(watchUrl);
        return this.respond(`${tag} Playing`, `Playing ${q} on YouTube.`);
      }
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
      await this.deps.openExternal(searchUrl);
      return this.respond(`${tag} YouTube`, `Searching YouTube for ${q}.`);
    }

    // Web search
    const searchMatch = /^(?:search|google)\s+(?:for\s+)?(.+)$/i.exec(text);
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

      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(rawTarget)) {
        const url = `https://${rawTarget}`;
        await this.deps.openExternal(url);
        return this.respond(`${tag} Opened URL`, `Opening ${rawTarget}`);
      }

      return this.respond('Navi', `I couldn't find "${rawTarget}".`, 'warn');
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

    const typeMatch = /^(?:type|write)\s+(.+)$/i.exec(text);
    if (typeMatch) {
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

    // Navi Brain (supports Vision + Ollama local, Gemini 2.5 Flash free, OpenRouter free, Groq, OpenAI, Custom)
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
          for (const action of brainRes.actions) {
            this.deps.onLog('info', 'Brain action', action);
            await this.run(action, source, depth + 1);
            await new Promise((r) => setTimeout(r, 240));
          }
          return {
            ok: true,
            message: brainRes.reply || `Ran ${brainRes.actions.length} action(s)`,
          };
        }
      } catch (err) {
        this.deps.onThinking?.(false);
        const msg = err instanceof Error ? err.message : String(err);
        return this.respond('Navi Brain error', msg, 'warn', false);
      }
    } else if (!this.deps.brain && depth === 0) {
      const aiReply = await this.tryOllama(text);
      if (aiReply) {
        return this.respond('Navi AI', aiReply, 'info', true);
      }
    }

    return this.respond(
      'Navi',
      `I heard "${text}". Connect a Brain (Ollama / Gemini / Groq / OpenAI) in the Navi Brain panel for full AI answers & smart actions.`,
      'info',
      true,
    );
  }
}
