import fs from 'node:fs';
import path from 'node:path';
import type { LogEntry, LogLevel } from './types';

const MAX_LOG_LINES = 1500;
const MAX_FILE_BYTES = 512 * 1024;

/** Scrub API keys or Bearer tokens before writing logs to disk. */
export function redactSecrets(input: string): string {
  return input
    .replace(/\bnvapi-[A-Za-z0-9_-]{12,}\b/g, 'nvapi-***REDACTED***')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, 'sk-***REDACTED***')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, 'AIza***REDACTED***')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._-]{16,}\b/gi, '$1***REDACTED***');
}

export class LogStore {
  private readonly filePath: string;
  private entries: LogEntry[] = [];
  private seq = 0;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, 'navi.log.jsonl');
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const lines = raw.split(/\r?\n/).filter(Boolean).slice(-MAX_LOG_LINES);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as Partial<LogEntry>;
          if (typeof parsed.ts === 'number' && typeof parsed.title === 'string' && typeof parsed.level === 'string') {
            this.seq += 1;
            this.entries.push({
              id: this.seq,
              ts: parsed.ts,
              level: parsed.level as LogLevel,
              title: parsed.title,
              detail: typeof parsed.detail === 'string' ? parsed.detail : undefined,
            });
          }
        } catch {
          // skip corrupt line
        }
      }
    } catch {
      this.entries = [];
    }
  }

  append(level: LogLevel, title: string, detail?: string): LogEntry {
    const safeTitle = redactSecrets(title).slice(0, 300);
    const safeDetail = detail !== undefined ? redactSecrets(detail).slice(0, 1000) : undefined;
    const entry: LogEntry = {
      id: ++this.seq,
      ts: Date.now(),
      level,
      title: safeTitle,
      detail: safeDetail,
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_LOG_LINES) {
      this.entries = this.entries.slice(-MAX_LOG_LINES);
    }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
      const size = fs.statSync(this.filePath).size;
      if (size > MAX_FILE_BYTES) {
        this.compact();
      }
    } catch {
      // keep in-memory copy even if disk write fails
    }
    return entry;
  }

  private compact(): void {
    const kept = this.entries.slice(-Math.floor(MAX_LOG_LINES / 2));
    const body = kept.map((e) => JSON.stringify(e)).join('\n');
    fs.writeFileSync(this.filePath, body ? `${body}\n` : '', 'utf8');
  }

  list(limit = 250): LogEntry[] {
    return this.entries.slice(-limit);
  }

  clear(): void {
    this.entries = [];
    try {
      fs.writeFileSync(this.filePath, '', 'utf8');
    } catch {
      // ignore
    }
  }

  getPath(): string {
    return this.filePath;
  }
}
