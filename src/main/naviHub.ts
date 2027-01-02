import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ConnectedDevice,
  LogEntry,
  NaviSkillInfo,
  PhoneHubStatus,
  RemoteAction,
  RemoteCommandPayload,
  SessionState,
} from './types';

export interface HubSnapshot {
  sessionState: SessionState;
  muted: boolean;
  speakEnabled?: boolean;
  controlEnabled: boolean;
  signedIn: boolean;
  previewDataUrl: string | null;
  skills: NaviSkillInfo[];
  logs: LogEntry[];
}

export interface HubCredentials {
  token: string;
  pin: string;
}

export interface NaviHubCallbacks {
  getSnapshot: () => HubSnapshot;
  onRemoteCommand: (cmd: RemoteCommandPayload) => Promise<{ ok: boolean; message?: string }>;
  onDevicesChanged: (devices: ConnectedDevice[]) => void;
  onLog: (level: LogEntry['level'], title: string, detail?: string) => void;
  loadCredentials?: () => HubCredentials | null;
  saveCredentials?: (creds: HubCredentials) => void;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.tzf': 'application/octet-stream',
  '.onnx': 'application/octet-stream',
  '.bin': 'application/octet-stream',
};

const TINYASR_ALLOWED_WASM = new Set(['tinyasr.wasm', 'tinyasr-relaxed.wasm']);
const TINYASR_ALLOWED_MODELS = new Set(['silero_vad.onnx', 'tinylid.bin', 'en.tzf', 'hi-mr-ur.tzf']);

const VALID_ACTIONS = new Set<RemoteAction>([
  'start',
  'stop',
  'mute',
  'unmute',
  'speak_mute',
  'speak_unmute',
  'control_on',
  'control_off',
  'refresh_preview',
]);

function detectDeviceLabel(userAgent: string): string {
  const ua = userAgent.toLowerCase();
  const osName = ua.includes('iphone')
    ? 'iPhone'
    : ua.includes('ipad')
      ? 'iPad'
      : ua.includes('android')
        ? 'Android'
        : ua.includes('windows')
          ? 'Windows'
          : ua.includes('mac os')
            ? 'Mac'
            : 'Device';
  const browser = ua.includes('edg/')
    ? 'Edge'
    : ua.includes('chrome/') && !ua.includes('edg/')
      ? 'Chrome'
      : ua.includes('safari/') && !ua.includes('chrome/')
        ? 'Safari'
        : ua.includes('firefox/')
          ? 'Firefox'
          : 'Browser';
  return `${osName} ${browser}`;
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MS = 30_000;

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getLanAddresses(): string[] {
  const nets = os.networkInterfaces();
  const addrs: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        addrs.push(info.address);
      }
    }
  }
  // Prefer typical home/office LAN ranges first
  return addrs.sort((a, b) => {
    const score = (ip: string) =>
      ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
    return score(a) - score(b);
  });
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = text ? JSON.parse(text) : {};
        resolve(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

export class NaviHub {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private port: number;
  private token = '';
  private pin = '';
  private qrDataUrl: string | null = null;
  private addresses: string[] = [];
  private failedPinAttempts = 0;
  private pinLockedUntil = 0;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly clients = new Map<WebSocket, ConnectedDevice>();

  constructor(
    private readonly mobileDir: string,
    private readonly callbacks: NaviHubCallbacks,
    preferredPort = 3780,
    private readonly tinyasrDir?: string,
  ) {
    this.port = preferredPort;
  }

  private rotateCredentials(): void {
    this.token = crypto.randomBytes(24).toString('base64url');
    this.pin = String(crypto.randomInt(100000, 1000000));
    this.failedPinAttempts = 0;
    this.pinLockedUntil = 0;
    try {
      this.callbacks.saveCredentials?.({ token: this.token, pin: this.pin });
    } catch {
      // ignore credential save errors
    }
  }

  private ensureCredentials(): void {
    if (this.token && this.pin) return;
    try {
      const saved = this.callbacks.loadCredentials?.();
      if (saved && saved.token.length >= 16 && /^\d{6}$/.test(saved.pin)) {
        this.token = saved.token;
        this.pin = saved.pin;
        return;
      }
    } catch {
      // fall through to generate fresh credentials
    }
    this.rotateCredentials();
  }

  private isAuthorized(req: http.IncomingMessage, urlObj?: URL): boolean {
    if (!this.token) return false;
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ')) {
      return safeEqual(auth.slice(7).trim(), this.token);
    }
    const queryToken = urlObj?.searchParams.get('token');
    if (queryToken) {
      return safeEqual(queryToken, this.token);
    }
    return false;
  }

  async getStatus(): Promise<PhoneHubStatus> {
    if (!this.server) {
      return {
        running: false,
        port: this.port,
        url: null,
        allUrls: [],
        pairUrl: null,
        pin: null,
        qrDataUrl: null,
        connectedPhones: 0,
        devices: [],
        addresses: [],
      };
    }
    const primaryIp = this.addresses[0] ?? '127.0.0.1';
    const url = `http://${primaryIp}:${this.port}`;
    const allUrls = this.addresses.map((ip) => `http://${ip}:${this.port}`);
    const pairUrl = `${url}/#pair=${this.token}`;
    if (!this.qrDataUrl) {
      this.qrDataUrl = await QRCode.toDataURL(pairUrl, {
        width: 220,
        margin: 1,
        color: { dark: '#0b0c10', light: '#eef1f7' },
      });
    }
    const devices = Array.from(this.clients.values());
    return {
      running: true,
      port: this.port,
      url,
      allUrls,
      pairUrl,
      pin: this.pin,
      qrDataUrl: this.qrDataUrl,
      connectedPhones: devices.length,
      devices,
      addresses: this.addresses,
    };
  }

  async makeExternalPairInfo(externalBaseUrl: string): Promise<{ pairUrl: string; qrDataUrl: string }> {
    const clean = externalBaseUrl.replace(/\/+$/, '');
    const pairUrl = `${clean}/#pair=${this.token}`;
    const qrDataUrl = await QRCode.toDataURL(pairUrl, {
      width: 220,
      margin: 1,
      color: { dark: '#0b0c10', light: '#eef1f7' },
    });
    return { pairUrl, qrDataUrl };
  }

  async start(): Promise<PhoneHubStatus> {
    if (this.server) return this.getStatus();

    this.addresses = getLanAddresses();
    this.ensureCredentials();
    this.qrDataUrl = null;

    const server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });

    const wss = new WebSocketServer({ noServer: true });
    wss.on('connection', (ws, req) => {
      const device: ConnectedDevice = {
        id: crypto.randomUUID(),
        name: detectDeviceLabel(String(req.headers['user-agent'] ?? '')),
        connectedAt: Date.now(),
      };
      this.clients.set(ws, device);
      this.callbacks.onDevicesChanged(Array.from(this.clients.values()));
      this.callbacks.onLog('info', 'Phone connected to Navi Hub', `${device.name} (${this.clients.size} connected)`);

      ws.send(JSON.stringify({ type: 'snapshot', data: this.callbacks.getSnapshot() }));

      ws.on('message', (raw) => {
        void this.handleWsMessage(ws, raw.toString('utf8'));
      });

      ws.on('close', () => {
        const gone = this.clients.get(ws);
        this.clients.delete(ws);
        this.callbacks.onDevicesChanged(Array.from(this.clients.values()));
        if (gone) {
          this.callbacks.onLog('info', 'Phone disconnected', gone.name);
        }
      });
    });

    server.on('upgrade', (req, socket, head) => {
      const urlObj = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
      if (urlObj.pathname !== '/ws' || !this.isAuthorized(req, urlObj)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, '0.0.0.0', () => {
        server.removeListener('error', reject);
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });

    this.server = server;
    this.wss = wss;

    // Keep idle WebSocket connections alive across Wi-Fi & mobile-data NATs
    this.heartbeatTimer = setInterval(() => {
      for (const ws of this.clients.keys()) {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.ping();
          } catch {
            // ignore closed socket
          }
        }
      }
    }, 15_000);
    this.heartbeatTimer.unref?.();

    const status = await this.getStatus();
    this.callbacks.onLog('info', 'Navi Phone Hub started', status.url ?? undefined);
    return status;
  }

  async rotatePairing(): Promise<PhoneHubStatus> {
    this.rotateCredentials();
    this.qrDataUrl = null;
    for (const ws of this.clients.keys()) {
      ws.close(4001, 'Pairing rotated');
    }
    this.clients.clear();
    this.callbacks.onDevicesChanged([]);
    this.callbacks.onLog('info', 'Pairing code rotated — previous phone sessions disconnected');
    return this.getStatus();
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const ws of this.clients.keys()) {
      try {
        ws.close(1000, 'Hub stopped');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.callbacks.onDevicesChanged([]);
    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        // ignore
      }
      this.wss = null;
    }
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // ignore
      }
      this.server = null;
    }
    this.token = '';
    this.pin = '';
    this.qrDataUrl = null;
  }

  broadcast(message: Record<string, unknown>): void {
    if (this.clients.size === 0) return;
    const raw = JSON.stringify(message);
    for (const ws of this.clients.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  }

  private async handleWsMessage(ws: WebSocket, raw: string): Promise<void> {
    if (raw.length > MAX_BODY_BYTES) return;
    try {
      const msg = JSON.parse(raw) as { type?: string; name?: unknown; text?: unknown; action?: unknown; id?: unknown };
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
        return;
      }
      if (msg.type === 'hello' && typeof msg.name === 'string' && msg.name.trim()) {
        const device = this.clients.get(ws);
        if (device) {
          device.name = msg.name.trim().slice(0, 48);
          this.callbacks.onDevicesChanged(Array.from(this.clients.values()));
        }
        return;
      }
      if (msg.type === 'command') {
        const result = await this.dispatchValidated(msg);
        ws.send(JSON.stringify({ type: 'ack', id: msg.id ?? null, ...result }));
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: 'ack', ok: false, message: String(err) }));
    }
  }

  private async dispatchValidated(body: Record<string, unknown>): Promise<{ ok: boolean; message?: string }> {
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 8192) : undefined;
    const rawAction = typeof body.action === 'string' ? (body.action as RemoteAction) : undefined;
    const action = rawAction && VALID_ACTIONS.has(rawAction) ? rawAction : undefined;
    if (!text && !action) {
      return { ok: false, message: 'Provide a command text or valid action.' };
    }
    return this.callbacks.onRemoteCommand({ source: 'phone', text, action });
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const urlObj = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
    const pathname = urlObj.pathname;

    // Allow cross-origin API & TinyASR on-device asset requests from hosted HTTPS PWA
    if (pathname.startsWith('/api/') || pathname.startsWith('/tinyasr/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
    }

    // Serve local TinyASR WASM & models (100% on-device, strict allowlist, zero external servers)
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/tinyasr/')) {
      if (!this.tinyasrDir) {
        sendJson(res, 404, { error: 'TinyASR assets not configured on desktop.' });
        return;
      }
      if (pathname === '/tinyasr/status') {
        const wasmFiles = Array.from(TINYASR_ALLOWED_WASM).filter((f) =>
          fs.existsSync(path.join(this.tinyasrDir!, 'wasm', f)),
        );
        const models = Array.from(TINYASR_ALLOWED_MODELS).filter((f) =>
          fs.existsSync(path.join(this.tinyasrDir!, 'models', f)),
        );
        sendJson(res, 200, {
          available: wasmFiles.length > 0 && models.includes('silero_vad.onnx') && (models.includes('hi-mr-ur.tzf') || models.includes('en.tzf')),
          wasmFiles,
          models,
          hasVad: models.includes('silero_vad.onnx'),
          hasLid: models.includes('tinylid.bin'),
        });
        return;
      }
      const match = /^\/tinyasr\/(wasm|models)\/([A-Za-z0-9._-]+)$/.exec(pathname);
      if (!match) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      const [, folder, name] = match;
      const allowed = folder === 'wasm' ? TINYASR_ALLOWED_WASM.has(name) : TINYASR_ALLOWED_MODELS.has(name);
      if (!allowed) {
        sendJson(res, 404, { error: 'Asset not allowed' });
        return;
      }
      const target = path.join(this.tinyasrDir, folder, name);
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        sendJson(res, 404, { error: 'TinyASR asset not installed' });
        return;
      }
      const stat = fs.statSync(target);
      const ext = path.extname(name).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Content-Length': String(stat.size),
        'Cache-Control': 'public, max-age=604800',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(target).pipe(res);
      return;
    }

    // Pair with 6-digit PIN
    if (req.method === 'POST' && pathname === '/api/pair') {
      if (Date.now() < this.pinLockedUntil) {
        sendJson(res, 429, { error: 'Too many failed attempts. Wait 30 seconds and try again.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
        if (!pin || !safeEqual(pin, this.pin)) {
          this.failedPinAttempts += 1;
          if (this.failedPinAttempts >= MAX_PIN_ATTEMPTS) {
            this.pinLockedUntil = Date.now() + PIN_LOCK_MS;
            this.failedPinAttempts = 0;
          }
          sendJson(res, 401, { error: 'Invalid pairing PIN.' });
          return;
        }
        this.failedPinAttempts = 0;
        sendJson(res, 200, { token: this.token });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad request' });
      }
      return;
    }

    // Authenticated state endpoint
    if (req.method === 'GET' && pathname === '/api/state') {
      if (!this.isAuthorized(req, urlObj)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      sendJson(res, 200, this.callbacks.getSnapshot());
      return;
    }

    // Authenticated command endpoint
    if (req.method === 'POST' && pathname === '/api/command') {
      if (!this.isAuthorized(req, urlObj)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = await this.dispatchValidated(body);
        sendJson(res, result.ok ? 200 : 400, result);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad request' });
      }
      return;
    }

    // Static mobile PWA assets (no auth required for shell, API/WS are fully gated)
    if (req.method === 'GET' || req.method === 'HEAD') {
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(this.mobileDir, relPath);
      const rootPrefix = path.resolve(this.mobileDir) + path.sep;
      if (resolved !== path.resolve(this.mobileDir, 'index.html') && !resolved.startsWith(rootPrefix)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        fs.createReadStream(resolved).pipe(res);
      }
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  }
}
