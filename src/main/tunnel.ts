import { spawn, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';

export interface TunnelStatus {
  running: boolean;
  url: string | null;
  error: string | null;
  installed: boolean;
}

const TRYCLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

export function findCloudflaredBinary(): string | null {
  const candidates = [
    'cloudflared.exe',
    'cloudflared',
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'cloudflared', 'cloudflared.exe'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
  ];
  for (const c of candidates) {
    if (c.includes(path.sep) && fs.existsSync(c)) return c;
  }
  return 'cloudflared';
}

export class TunnelManager {
  private proc: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private url: string | null = null;
  private error: string | null = null;
  private installed = true;

  getStatus(): TunnelStatus {
    return {
      running: Boolean(this.proc),
      url: this.url,
      error: this.error,
      installed: this.installed,
    };
  }

  async start(localPort: number, onUpdate: (status: TunnelStatus) => void): Promise<TunnelStatus> {
    if (this.proc && this.url) return this.getStatus();
    this.stop();

    const bin = findCloudflaredBinary() ?? 'cloudflared';
    this.url = null;
    this.error = null;

    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          resolve(this.getStatus());
        }
      };

      const child = spawn(
        bin,
        ['tunnel', '--url', `http://127.0.0.1:${localPort}`, '--no-autoupdate'],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      );
      this.proc = child;

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        const match = TRYCLOUDFLARE_RE.exec(text);
        if (match && !this.url) {
          this.url = match[0];
          this.error = null;
          onUpdate(this.getStatus());
          finish();
        }
      };

      child.stdout.on('data', handleChunk);
      child.stderr.on('data', handleChunk);

      child.on('error', (err) => {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          this.installed = false;
          this.error = 'cloudflared is not installed. Run: winget install Cloudflare.cloudflared';
        } else {
          this.error = err.message;
        }
        this.proc = null;
        this.url = null;
        onUpdate(this.getStatus());
        finish();
      });

      child.on('exit', () => {
        this.proc = null;
        if (!this.url && !this.error) {
          this.error = 'Tunnel exited before issuing a public URL.';
        }
        this.url = null;
        onUpdate(this.getStatus());
        finish();
      });

      const timeout = setTimeout(() => {
        if (!this.url) {
          this.error = 'Timed out waiting for Cloudflare Tunnel URL.';
          onUpdate(this.getStatus());
          finish();
        }
      }, 25_000);
    });
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.url = null;
    this.error = null;
  }
}
