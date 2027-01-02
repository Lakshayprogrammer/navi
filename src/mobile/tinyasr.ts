// On-device TinyASR WebAssembly streaming engine (Apache 2.0, TelegramMessenger/TinyASR).
// Runs 100% locally in a Web Worker — zero audio ever leaves the device.

import { verifyVoiceprint, type VoiceprintProfile, type VoiceVerifyOutcome } from './voiceprint.js';

export type TinyAsrLang = 'hi' | 'en-US' | 'hi-Deva' | 'mr' | 'ur' | 'auto';

export interface TinyAsrWord {
  text: string;
  start?: number;
  join?: boolean;
}

export interface TinyAsrEvent {
  type: 'partial' | 'commit' | 'replace' | 'eou';
  open?: TinyAsrWord[];
  tail?: TinyAsrWord[];
  words?: TinyAsrWord[];
  prob?: number;
  value?: number;
  eou?: number;
}

export interface TinyAsrCallbacks {
  onStatus: (status: 'idle' | 'loading' | 'listening' | 'error', detail?: string) => void;
  onWakeState?: (awake: boolean, seconds?: number) => void;
  onHearing?: (partial: string) => void;
  onVoiceVerify?: (outcome: VoiceVerifyOutcome, heardText: string) => void;
  onCommand: (text: string, meta: { lang: string; wakeOnly: boolean }) => void;
}

export interface TinyAsrOptions {
  /** Base URL serving `/wasm/*` and `/models/*` (e.g. `/tinyasr/` or `http://127.0.0.1:3780/tinyasr/`). */
  baseUrl?: string;
  /** Optional direct asset reader (used by Desktop Electron IPC so it works even if Phone Hub is off). */
  readAsset?: (relPath: string) => Promise<ArrayBuffer>;
  /** Optional on-device voiceprint getter for "Only obey my voice" filtering. */
  getVoiceprint?: () => VoiceprintProfile | null;
  /** Initial language (`hi` = Hinglish, `en-US` = English, `auto` = tinylid). */
  lang?: TinyAsrLang;
  /** Bypass wake word gate (e.g. Mobile Live Talk mode). */
  bypassWake?: boolean;
  /** Listening window in ms after bare wake word (default 5000 ms). */
  wakeWindowMs?: number;
  callbacks: TinyAsrCallbacks;
}

const MODEL_FOR_LANG: Record<Exclude<TinyAsrLang, 'auto'>, { file: string; code: string }> = {
  hi: { file: 'hi-mr-ur.tzf', code: 'hi' },
  'hi-Deva': { file: 'hi-mr-ur.tzf', code: 'hi-Deva' },
  mr: { file: 'hi-mr-ur.tzf', code: 'mr' },
  ur: { file: 'hi-mr-ur.tzf', code: 'ur' },
  'en-US': { file: 'en.tzf', code: 'en-US' },
};

const LID_MODEL_MAP: Record<string, { file: string; code: string }> = {
  en: { file: 'en.tzf', code: 'en-US' },
  hi: { file: 'hi-mr-ur.tzf', code: 'hi' },
  mr: { file: 'hi-mr-ur.tzf', code: 'mr' },
  ur: { file: 'hi-mr-ur.tzf', code: 'ur' },
};

// Matches English, Hinglish, phonetic variants, and Devanagari wake phrases.
const WAKE_NAME = '(?:navi|nabi|nawi|navy|नवी|नावी|नबी)';
const WAKE_PREFIX = '(?:hello|helo|hlo|hay|hey|hi|ok|okay|yo|sun|suno|arre|are|हेलो|हैलो|हे|ओके|सुनो|सुन)';
const WAKE_CMD_RE = new RegExp(`(?:^|[\\s,.!?])(?:${WAKE_PREFIX}\\s+)?${WAKE_NAME}[,:.!?\\s]+(.+)$`, 'i');
const WAKE_ONLY_RE = new RegExp(`^(?:(?:${WAKE_PREFIX}\\s+)?${WAKE_NAME}|are\\s+you\\s+there(?:\\s+${WAKE_NAME})?)[.!?।۔\\s]*$`, 'i');

const WORKER_SOURCE = `
let MEM, x = null, vad = null, S = 0, G = 0, M = 0;
let lidH = 0, lidN = 0, lidLangs = [];
const models = {};
const mem = () => new Uint8Array(MEM.buffer);
function str(p) {
  if (!p) return "";
  const m = mem();
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.slice(p, e));
}
function put(b) {
  const p = x.tinyasr_alloc(b.length);
  mem().set(b, p);
  return [p, b.length];
}
function cstr(s) {
  return put(new TextEncoder().encode(s + "\\0"));
}
function free(pair) {
  x.tinyasr_dealloc(pair[0], pair[1]);
}
function withPcm(a, f) {
  const p = x.tinyasr_alloc(a.length * 4);
  new Float32Array(MEM.buffer, p, a.length).set(a);
  try { return f(p); } finally { x.tinyasr_dealloc(p, a.length * 4); }
}
function loadModel(file, buf) {
  if (models[file]) return;
  const a = put(new Uint8Array(buf));
  const v = put(vad);
  const err = x.tinyasr_alloc(256);
  mem()[err] = 0;
  const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
  free(a);
  free(v);
  const e = str(err);
  x.tinyasr_dealloc(err, 256);
  if (!m) throw new Error(e || ("Failed to load model " + file));
  models[file] = m;
}
function loadLid(buf) {
  if (lidH) return;
  const b = new Uint8Array(buf);
  const p = x.tinylid_alloc(b.length);
  mem().set(b, p);
  lidH = x.tinylid_load(p, b.length);
  x.tinylid_dealloc(p, b.length);
  if (!lidH) return;
  lidN = x.tinylid_num_languages(lidH);
  lidLangs = [];
  for (let i = 0; i < lidN; i++) lidLangs.push(str(x.tinylid_language(lidH, i)));
}
function newSession(file, lang) {
  const modelPtr = models[file];
  if (!modelPtr) throw new Error("Model not loaded: " + file);
  const l = cstr(lang);
  const err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const s = x.tinyasr_session_new(modelPtr, l[0], x.tinyasr_clock(), 0, 0, err, 512);
  const e = str(err);
  free(l);
  x.tinyasr_dealloc(err, 512);
  if (!s) throw new Error(e || "Could not start TinyASR session");
  return s;
}
function stopSession() {
  if (!S) return;
  const s = S;
  S = 0;
  try {
    const raw = str(x.tinyasr_session_finish(s));
    if (raw) postMessage({ type: "events", gen: G, ev: JSON.parse(raw) });
  } catch {}
  finally { x.tinyasr_session_free(s); }
}

onmessage = (ev) => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      vad = new Uint8Array(m.vad);
      const ex = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), {
        env: { now: () => performance.now() / 1000 }
      }).exports;
      x = ex;
      MEM = ex.memory;
      if (m.lid) loadLid(m.lid);
      postMessage({ type: "ready", hasLid: Boolean(lidH), lidLangs });
    } else if (m.type === "model") {
      loadModel(m.file, m.buf);
      postMessage({ type: "loaded", file: m.file });
    } else if (m.type === "start") {
      stopSession();
      G = m.gen;
      M = models[m.file];
      S = newSession(m.file, m.lang);
      postMessage({ type: "started", gen: G, file: m.file, lang: m.lang });
    } else if (m.type === "audio") {
      if (S && m.gen === G) {
        const raw = str(withPcm(m.x, (p) => x.tinyasr_session_push(S, p, m.x.length)));
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.length) postMessage({ type: "events", gen: G, ev: parsed });
        }
      }
    } else if (m.type === "replay") {
      if (S) { x.tinyasr_session_free(S); S = 0; }
      G = m.gen;
      M = models[m.file];
      S = newSession(m.file, m.lang);
      const evs = [];
      for (const c of m.chunks) {
        const raw = str(withPcm(c, (p) => x.tinyasr_session_push(S, p, c.length)));
        if (raw) evs.push(...JSON.parse(raw));
      }
      postMessage({ type: "events", gen: G, reset: true, ev: evs });
    } else if (m.type === "detect") {
      if (!lidH || !lidN) { postMessage({ type: "lid", id: m.id, lang: null, p: 0 }); return; }
      const a = x.tinylid_alloc(m.x.length * 4);
      const o = x.tinylid_alloc(lidN * 4);
      new Float32Array(MEM.buffer, a, m.x.length).set(m.x);
      const rc = x.tinylid_predict(lidH, a, m.x.length, 16000, 0, o);
      const probs = rc === 0 ? new Float32Array(MEM.buffer, o, lidN).slice() : null;
      x.tinylid_dealloc(a, m.x.length * 4);
      x.tinylid_dealloc(o, lidN * 4);
      if (!probs) { postMessage({ type: "lid", id: m.id, lang: null, p: 0 }); return; }
      let bestI = 0, bestP = -1;
      for (let i = 0; i < probs.length; i++) {
        if (probs[i] > bestP) { bestP = probs[i]; bestI = i; }
      }
      postMessage({ type: "lid", id: m.id, lang: lidLangs[bestI] || null, p: bestP });
    } else if (m.type === "reset") {
      stopSession();
      if (m.file && m.lang && models[m.file]) {
        G = m.gen;
        S = newSession(m.file, m.lang);
      }
    } else if (m.type === "stop") {
      stopSession();
      postMessage({ type: "stopped", gen: m.gen });
    }
  } catch (err) {
    postMessage({ type: "error", request: m.type, file: m.file, text: String(err && err.message || err) });
  }
};
`;

const WORKLET_SOURCE = `
class NaviPcm16k extends AudioWorkletProcessor {
  constructor() {
    super();
    this.r = sampleRate / 16000;
    this.t = 0;
    this.p = 0;
    this.q = 0;
    this.out = [];
  }
  process(inputs) {
    const c = inputs[0] && inputs[0][0];
    if (!c) return true;
    const r = this.r, n = c.length, x = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const a = j > 0 ? c[j - 1] : this.p;
      const b = c[j];
      const d = j + 1 < n ? c[j + 1] : c[j];
      x[j] = r >= 2 ? (a + b + d) / 3 : b;
    }
    let t = this.t;
    while (t < n - 1) {
      const k = Math.floor(t);
      const f = t - k;
      const a = k < 0 ? this.q : x[k];
      this.out.push(a + (x[k + 1] - a) * f);
      t += r;
    }
    this.t = t - n;
    this.p = c[n - 1];
    this.q = x[n - 1];
    if (this.out.length >= 640) {
      const chunk = Float32Array.from(this.out);
      this.out = [];
      this.port.postMessage(chunk, [chunk.buffer]);
    }
    return true;
  }
}
registerProcessor("navi-pcm-16k", NaviPcm16k);
`;

function wordsToText(words: TinyAsrWord[]): string {
  let out = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w?.text) continue;
    if (w.text === '\n' || w.text === '\n\n') {
      out += ' ';
      continue;
    }
    if (out.length > 0 && !w.join) out += ' ';
    out += w.text;
  }
  return out.replace(/\s+/g, ' ').trim();
}

export class TinyAsrClient {
  private worker: Worker | null = null;
  private workerReady = false;
  private initPromise: Promise<void> | null = null;
  private readonly loadedModels = new Set<string>();
  private readonly pendingLoads = new Map<string, { resolve: () => void; reject: (err: Error) => void }>();
  private readonly pendingLid = new Map<number, (res: { lang: string | null; p: number }) => void>();
  private lidSeq = 0;
  private hasLid = false;

  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private running = false;
  private paused = false;
  private bypassWake: boolean;
  private lang: TinyAsrLang;
  private activeFile = 'hi-mr-ur.tzf';
  private activeCode = 'hi';
  private readonly wakeWindowMs: number;
  private gen = 0;

  private committed: TinyAsrWord[] = [];
  private openWords: TinyAsrWord[] = [];
  private tailWords: TinyAsrWord[] = [];
  private lastPartialText = '';
  private finalizeTimer: number | null = null;
  private awakeUntil = 0;
  private wakeTimer: number | null = null;
  private recentChunks: Float32Array[] = [];
  private recentSamples = 0;
  private uttChunks: Float32Array[] = [];
  private uttSamples = 0;
  private lidBusy = false;
  private lastLidCheckAt = 0;
  private lastDispatchedText = '';
  private lastDispatchedAt = 0;

  constructor(private readonly opts: TinyAsrOptions) {
    this.lang = opts.lang ?? 'hi';
    this.bypassWake = Boolean(opts.bypassWake);
    this.wakeWindowMs = opts.wakeWindowMs ?? 5000;
  }

  isRunning(): boolean {
    return this.running;
  }

  setBypassWake(bypass: boolean): void {
    this.bypassWake = bypass;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.clearUtteranceBuffers();
    }
  }

  getLanguage(): TinyAsrLang {
    return this.lang;
  }

  async setLanguage(lang: TinyAsrLang): Promise<void> {
    this.lang = lang;
    if (!this.running || !this.workerReady) return;
    const target = this.resolveTarget(lang);
    await this.ensureModelLoaded(target.file);
    this.activeFile = target.file;
    this.activeCode = target.code;
    this.clearUtteranceBuffers();
    this.gen += 1;
    this.worker?.postMessage({ type: 'start', gen: this.gen, file: target.file, lang: target.code });
    this.opts.callbacks.onStatus('listening', `TinyASR (${lang}) ready`);
  }

  private resolveTarget(lang: TinyAsrLang): { file: string; code: string } {
    if (lang === 'auto') {
      return { file: this.activeFile || 'hi-mr-ur.tzf', code: this.activeCode || 'hi' };
    }
    return MODEL_FOR_LANG[lang] ?? MODEL_FOR_LANG.hi;
  }

  private async fetchAsset(relPath: string): Promise<ArrayBuffer> {
    if (this.opts.readAsset) {
      return this.opts.readAsset(relPath);
    }
    const base = (this.opts.baseUrl ?? '/tinyasr/').replace(/\/+$/, '');
    const url = `${base}/${relPath.replace(/^\/+/, '')}`;
    const cacheName = 'navi-tinyasr-v1';
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(cacheName);
        const hit = await cache.match(url);
        if (hit && hit.ok) return hit.arrayBuffer();
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
        await cache.put(url, res.clone());
        return res.arrayBuffer();
      } catch {
        // fall through to uncached fetch
      }
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
    return res.arrayBuffer();
  }

  private async ensureWorker(): Promise<void> {
    if (this.workerReady) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      this.opts.callbacks.onStatus('loading', 'Loading TinyASR on-device engine…');

      const wasmBuf = await this.fetchAsset('wasm/tinyasr-relaxed.wasm')
        .then((buf) => (WebAssembly.validate(buf) ? buf : this.fetchAsset('wasm/tinyasr.wasm')))
        .catch(() => this.fetchAsset('wasm/tinyasr.wasm'));
      const vadBuf = await this.fetchAsset('models/silero_vad.onnx');
      const lidBuf = await this.fetchAsset('models/tinylid.bin').catch(() => null);

      const blobUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
      const worker = new Worker(blobUrl);
      worker.addEventListener('message', () => URL.revokeObjectURL(blobUrl), { once: true });
      this.worker = worker;

      await new Promise<void>((resolve, reject) => {
        const onInitMsg = (ev: MessageEvent) => {
          const m = ev.data as { type?: string; hasLid?: boolean; text?: string };
          if (m.type === 'ready') {
            this.workerReady = true;
            this.hasLid = Boolean(m.hasLid);
            worker.removeEventListener('message', onInitMsg);
            worker.addEventListener('message', (e) => this.handleWorkerMessage(e));
            resolve();
          } else if (m.type === 'error') {
            worker.removeEventListener('message', onInitMsg);
            reject(new Error(m.text ?? 'TinyASR init failed'));
          }
        };
        worker.addEventListener('message', onInitMsg);
        const transfers: Transferable[] = [wasmBuf, vadBuf];
        if (lidBuf) transfers.push(lidBuf);
        worker.postMessage({ type: 'init', wasm: wasmBuf, vad: vadBuf, lid: lidBuf }, transfers);
      });
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  private async ensureModelLoaded(file: string): Promise<void> {
    if (this.loadedModels.has(file)) return;
    if (this.pendingLoads.has(file)) {
      return new Promise((resolve, reject) => {
        const prev = this.pendingLoads.get(file)!;
        this.pendingLoads.set(file, {
          resolve: () => { prev.resolve(); resolve(); },
          reject: (e) => { prev.reject(e); reject(e); },
        });
      });
    }
    this.opts.callbacks.onStatus('loading', `Loading on-device model (${file})…`);
    const buf = await this.fetchAsset(`models/${file}`);
    await new Promise<void>((resolve, reject) => {
      this.pendingLoads.set(file, { resolve, reject });
      this.worker!.postMessage({ type: 'model', file, buf }, [buf]);
    });
  }

  private handleWorkerMessage(ev: MessageEvent): void {
    const m = ev.data as {
      type?: string;
      file?: string;
      gen?: number;
      reset?: boolean;
      ev?: TinyAsrEvent[];
      id?: number;
      lang?: string | null;
      p?: number;
      text?: string;
    };
    if (m.type === 'loaded' && m.file) {
      this.loadedModels.add(m.file);
      const pending = this.pendingLoads.get(m.file);
      this.pendingLoads.delete(m.file);
      pending?.resolve();
      return;
    }
    if (m.type === 'lid' && typeof m.id === 'number') {
      const cb = this.pendingLid.get(m.id);
      this.pendingLid.delete(m.id);
      cb?.({ lang: m.lang ?? null, p: m.p ?? 0 });
      return;
    }
    if (m.type === 'error') {
      if (m.file && this.pendingLoads.has(m.file)) {
        const pending = this.pendingLoads.get(m.file);
        this.pendingLoads.delete(m.file);
        pending?.reject(new Error(m.text ?? 'Model load error'));
        return;
      }
      this.opts.callbacks.onStatus('error', m.text ?? 'TinyASR runtime error');
      return;
    }
    if (m.type === 'events' && m.gen === this.gen && Array.isArray(m.ev)) {
      if (this.paused) return;
      if (m.reset) {
        this.committed = [];
        this.openWords = [];
        this.tailWords = [];
      }
      let sawEou = false;
      for (const e of m.ev) {
        if (e.type === 'commit' && Array.isArray(e.words)) {
          this.committed.push(...e.words);
          this.openWords = [];
          this.tailWords = [];
        } else if (e.type === 'replace' && Array.isArray(e.words)) {
          this.committed = [...e.words];
          this.openWords = [];
          this.tailWords = [];
        } else if (e.type === 'partial') {
          this.openWords = Array.isArray(e.open) ? e.open : [];
          this.tailWords = Array.isArray(e.tail) ? e.tail : [];
        } else if (e.type === 'eou') {
          const val = typeof e.prob === 'number' ? e.prob : typeof e.value === 'number' ? e.value : (e.eou ?? 0);
          if (val > 0.5) sawEou = true;
        }
      }

      const fullText = wordsToText([...this.committed, ...this.openWords, ...this.tailWords]);
      if (fullText && fullText !== this.lastPartialText) {
        this.lastPartialText = fullText;
        // Extend active awake window while user is actively speaking
        if (Date.now() < this.awakeUntil) {
          this.resetWakeTimer(this.wakeWindowMs + 1200);
        }
        this.opts.callbacks.onHearing?.(fullText);
        this.scheduleFinalize();
      }
      if (sawEou && fullText) {
        this.finalizeUtterance();
      } else if (fullText && this.committed.length > 0 && this.openWords.length === 0 && this.tailWords.length === 0) {
        this.scheduleFinalize(850);
      }
    }
  }

  private scheduleFinalize(delayMs = 1350): void {
    if (this.finalizeTimer !== null) window.clearTimeout(this.finalizeTimer);
    this.finalizeTimer = window.setTimeout(() => {
      this.finalizeTimer = null;
      this.finalizeUtterance();
    }, delayMs);
  }

  private clearUtteranceBuffers(): void {
    this.committed = [];
    this.openWords = [];
    this.tailWords = [];
    this.lastPartialText = '';
    if (this.finalizeTimer !== null) {
      window.clearTimeout(this.finalizeTimer);
      this.finalizeTimer = null;
    }
  }

  private resetWakeTimer(ms = this.wakeWindowMs): void {
    this.awakeUntil = Date.now() + ms;
    if (this.wakeTimer !== null) window.clearTimeout(this.wakeTimer);
    this.wakeTimer = window.setTimeout(() => {
      this.wakeTimer = null;
      this.awakeUntil = 0;
      this.opts.callbacks.onWakeState?.(false);
    }, ms);
  }

  private finalizeUtterance(): void {
    const raw = wordsToText([...this.committed, ...this.openWords, ...this.tailWords]);
    const pcmSnapshot = this.drainUtterancePcm();
    this.clearUtteranceBuffers();
    if (!raw || raw.length < 2) return;

    // Fresh rolling session keeps memory tiny & latency crisp
    if (this.running && this.worker) {
      this.gen += 1;
      this.recentChunks = [];
      this.recentSamples = 0;
      this.worker.postMessage({ type: 'reset', gen: this.gen, file: this.activeFile, lang: this.activeCode });
    }

    // Deduplicate rapid duplicate emissions
    const now = Date.now();
    const norm = raw.toLowerCase();
    if (norm === this.lastDispatchedText && now - this.lastDispatchedAt < 1400) return;
    this.lastDispatchedText = norm;
    this.lastDispatchedAt = now;

    // On-device Voice Lock verification ("Only obey my voice")
    const vp = this.opts.getVoiceprint?.() ?? null;
    if (vp && vp.enabled && pcmSnapshot.length > 0) {
      const outcome = verifyVoiceprint(pcmSnapshot, vp);
      this.opts.callbacks.onVoiceVerify?.(outcome, raw);
      if (outcome.checked && !outcome.matched) {
        return; // Block unrecognized speaker silently
      }
    }

    if (this.bypassWake) {
      this.opts.callbacks.onCommand(raw, { lang: this.activeCode, wakeOnly: false });
      return;
    }

    if (WAKE_ONLY_RE.test(raw)) {
      this.resetWakeTimer(this.wakeWindowMs);
      this.opts.callbacks.onWakeState?.(true, Math.round(this.wakeWindowMs / 1000));
      this.opts.callbacks.onCommand(raw, { lang: this.activeCode, wakeOnly: true });
      return;
    }

    const wakeCmd = WAKE_CMD_RE.exec(raw);
    if (wakeCmd?.[1]) {
      const cmd = wakeCmd[1].trim();
      if (cmd) {
        this.resetWakeTimer(this.wakeWindowMs);
        this.opts.callbacks.onWakeState?.(true, Math.round(this.wakeWindowMs / 1000));
        this.opts.callbacks.onCommand(cmd, { lang: this.activeCode, wakeOnly: false });
        return;
      }
    }

    if (now < this.awakeUntil) {
      // User spoke inside the 5-second command window
      this.opts.callbacks.onCommand(raw, { lang: this.activeCode, wakeOnly: false });
      this.awakeUntil = 0;
      if (this.wakeTimer !== null) {
        window.clearTimeout(this.wakeTimer);
        this.wakeTimer = null;
      }
      this.opts.callbacks.onWakeState?.(false);
    }
  }

  private drainUtterancePcm(): Float32Array {
    if (!this.uttSamples) return new Float32Array(0);
    const merged = new Float32Array(this.uttSamples);
    let offset = 0;
    for (const c of this.uttChunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    this.uttChunks = [];
    this.uttSamples = 0;
    return merged;
  }

  private pushUtterancePcm(chunk: Float32Array): void {
    if (!this.opts.getVoiceprint?.()?.enabled) {
      if (this.uttChunks.length) {
        this.uttChunks = [];
        this.uttSamples = 0;
      }
      return;
    }
    this.uttChunks.push(chunk.slice());
    this.uttSamples += chunk.length;
    // Keep rolling last 5 seconds of 16 kHz mono audio
    while (this.uttSamples > 5 * 16000 && this.uttChunks.length > 1) {
      const drop = this.uttChunks.shift()!;
      this.uttSamples -= drop.length;
    }
  }

  private maybeRunAutoLid(chunk: Float32Array): void {
    if (this.lang !== 'auto' || !this.hasLid || this.lidBusy) return;
    this.recentChunks.push(chunk.slice());
    this.recentSamples += chunk.length;
    while (this.recentSamples > 4 * 16000 && this.recentChunks.length > 1) {
      const removed = this.recentChunks.shift()!;
      this.recentSamples -= removed.length;
    }
    const now = Date.now();
    if (this.recentSamples < 1.2 * 16000 || now - this.lastLidCheckAt < 2500) return;

    const merged = new Float32Array(this.recentSamples);
    let offset = 0;
    for (const c of this.recentChunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    this.lidBusy = true;
    this.lastLidCheckAt = now;
    const id = ++this.lidSeq;
    const promise = new Promise<{ lang: string | null; p: number }>((resolve) => {
      this.pendingLid.set(id, resolve);
    });
    this.worker?.postMessage({ type: 'detect', id, x: merged }, [merged.buffer]);
    void promise.then(async (res) => {
      this.lidBusy = false;
      if (!this.running || !res.lang || res.p < 0.72) return;
      const mapped = LID_MODEL_MAP[res.lang];
      if (!mapped || (mapped.file === this.activeFile && mapped.code === this.activeCode)) return;
      try {
        await this.ensureModelLoaded(mapped.file);
        if (!this.running) return;
        this.activeFile = mapped.file;
        this.activeCode = mapped.code;
        this.gen += 1;
        this.worker?.postMessage({
          type: 'replay',
          gen: this.gen,
          file: mapped.file,
          lang: mapped.code,
          chunks: this.recentChunks.map((c) => c.slice()),
        });
      } catch {
        // ignore auto-switch errors and continue on active model
      }
    });
  }

  private async openMic(raw: boolean, onChunk: (chunk: Float32Array) => void): Promise<void> {
    this.closeMic();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: raw
        ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        : { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    const ctx = new AudioContext();
    const modUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
    try {
      await ctx.audioWorklet.addModule(modUrl);
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'navi-pcm-16k');
      node.port.onmessage = (ev: MessageEvent<Float32Array>) => onChunk(ev.data);
      src.connect(node);
      if (ctx.state === 'suspended') await ctx.resume();
      this.stream = stream;
      this.ctx = ctx;
      this.node = node;
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
      throw err;
    } finally {
      URL.revokeObjectURL(modUrl);
    }
  }

  private closeMic(): void {
    if (this.node) {
      this.node.port.onmessage = null;
      this.node.disconnect();
      this.node = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  async start(): Promise<void> {
    if (this.running) return;
    await this.ensureWorker();
    const target = this.resolveTarget(this.lang);
    await this.ensureModelLoaded(target.file);
    this.activeFile = target.file;
    this.activeCode = target.code;
    this.clearUtteranceBuffers();
    this.recentChunks = [];
    this.recentSamples = 0;
    this.uttChunks = [];
    this.uttSamples = 0;

    let peak = 0;
    let heard = 0;
    let usingRaw = true;
    const onChunk = (chunk: Float32Array) => {
      if (!this.running || this.paused) return;
      for (let i = 0; i < chunk.length; i++) {
        const v = Math.abs(chunk[i]);
        if (v > peak) peak = v;
      }
      heard += chunk.length;
      if (usingRaw && heard >= 2 * 16000 && peak < 0.001) {
        usingRaw = false;
        heard = 0;
        void this.openMic(false, onChunk).catch((err) =>
          this.opts.callbacks.onStatus('error', `Microphone error: ${err instanceof Error ? err.message : String(err)}`),
        );
        return;
      }
      this.pushUtterancePcm(chunk);
      this.maybeRunAutoLid(chunk);
      this.worker?.postMessage({ type: 'audio', gen: this.gen, x: chunk }, [chunk.buffer]);
    };

    await this.openMic(true, onChunk);
    this.running = true;
    this.gen += 1;
    this.worker?.postMessage({ type: 'start', gen: this.gen, file: target.file, lang: target.code });
    this.opts.callbacks.onStatus('listening', `TinyASR on-device (${this.lang})`);
  }

  stop(): void {
    this.running = false;
    this.closeMic();
    this.clearUtteranceBuffers();
    if (this.wakeTimer !== null) {
      window.clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
    this.awakeUntil = 0;
    if (this.worker && this.workerReady) {
      this.worker.postMessage({ type: 'stop', gen: this.gen });
    }
    this.opts.callbacks.onStatus('idle', 'TinyASR stopped');
  }

  dispose(): void {
    this.stop();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.workerReady = false;
    this.initPromise = null;
    this.loadedModels.clear();
  }
}
