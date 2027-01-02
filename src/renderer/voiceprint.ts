// On-device Voiceprint Verifier ("Only obey my voice") — 100% local, zero cloud upload.
// Extracts a 32-dim acoustic speaker embedding from 16 kHz mono float32 PCM:
//   - 13 MFCC means (c1..c13, excluding energy c0 for volume invariance)
//   - 13 MFCC std deviations (timbre/formant dynamics)
//   - 2 pitch (F0) stats via normalized autocorrelation (65..400 Hz)
//   - 2 spectral centroid stats + 2 spectral flatness stats
// Intended as a personal acoustic voice filter (not bank-grade biometric authentication).

export const VOICEPRINT_DIM = 32;
export const VOICEPRINT_SAMPLE_RATE = 16000;
export const DEFAULT_VOICE_THRESHOLD = 0.78;
export const MIN_ENROLL_VOICED_SEC = 1.0;
export const MIN_VERIFY_VOICED_SEC = 0.45;

export interface VoiceprintProfile {
  enabled: boolean;
  ownerName: string;
  threshold: number;
  embedding: number[];
  samples: number;
  enrolledAt: number;
}

export interface VoiceprintResult {
  embedding: number[];
  voicedSec: number;
  totalSec: number;
  quality: 'good' | 'ok' | 'low';
}

export interface VoiceVerifyOutcome {
  checked: boolean;
  matched: boolean;
  score: number;
  threshold: number;
  voicedSec: number;
  ownerName: string;
  reason?: 'insufficient_speech' | 'disabled' | 'not_enrolled';
}

const FRAME_LEN = 400; // 25 ms @ 16 kHz
const HOP_LEN = 160;   // 10 ms @ 16 kHz
const FFT_SIZE = 512;
const NUM_MELS = 26;
const NUM_MFCC = 13;

// Precompute Hamming window
const HAMMING = new Float32Array(FRAME_LEN);
for (let i = 0; i < FRAME_LEN; i++) {
  HAMMING[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME_LEN - 1));
}

// Precompute Mel filterbank (80 Hz .. 7600 Hz)
const hzToMel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
const melToHz = (mel: number) => 700 * (Math.pow(10, mel / 2595) - 1);

const MEL_FILTERS: Array<{ start: number; weights: Float32Array }> = (() => {
  const numBins = FFT_SIZE / 2 + 1;
  const minMel = hzToMel(80);
  const maxMel = hzToMel(7600);
  const points = new Array<number>(NUM_MELS + 2);
  for (let i = 0; i < points.length; i++) {
    const mel = minMel + ((maxMel - minMel) * i) / (NUM_MELS + 1);
    points[i] = Math.floor(((FFT_SIZE + 1) * melToHz(mel)) / VOICEPRINT_SAMPLE_RATE);
  }
  const filters: Array<{ start: number; weights: Float32Array }> = [];
  for (let m = 1; m <= NUM_MELS; m++) {
    const left = Math.max(0, points[m - 1]);
    const center = Math.max(left + 1, points[m]);
    const right = Math.min(numBins - 1, Math.max(center + 1, points[m + 1]));
    const len = right - left + 1;
    const weights = new Float32Array(len);
    for (let k = left; k <= right; k++) {
      if (k <= center) weights[k - left] = (k - left) / (center - left);
      else weights[k - left] = (right - k) / Math.max(1, right - center);
    }
    filters.push({ start: left, weights });
  }
  return filters;
})();

// Precompute DCT-II matrix for c1..c13 (skip c0 overall loudness)
const DCT_MATRIX: Float32Array[] = (() => {
  const rows: Float32Array[] = [];
  for (let c = 1; c <= NUM_MFCC; c++) {
    const row = new Float32Array(NUM_MELS);
    for (let m = 0; m < NUM_MELS; m++) {
      row[m] = Math.cos((Math.PI * c * (m + 0.5)) / NUM_MELS);
    }
    rows.push(row);
  }
  return rows;
})();

// In-place radix-2 Cooley-Tukey FFT
function fftMagnitudeSq(re: Float32Array, im: Float32Array, outPower: Float32Array): void {
  const n = FFT_SIZE;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const uRe = re[i + k];
        const uIm = im[i + k];
        const vRe = re[i + k + half] * wRe - im[i + k + half] * wIm;
        const vIm = re[i + k + half] * wIm + im[i + k + half] * wRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }
  const bins = n / 2 + 1;
  for (let k = 0; k < bins; k++) {
    outPower[k] = re[k] * re[k] + im[k] * im[k] + 1e-10;
  }
}

function estimatePitchHz(frame: Float32Array): number | null {
  const minLag = Math.floor(VOICEPRINT_SAMPLE_RATE / 400); // 40 samples (400 Hz)
  const maxLag = Math.floor(VOICEPRINT_SAMPLE_RATE / 65);  // 246 samples (65 Hz)
  let e0 = 0;
  for (let i = 0; i < frame.length; i++) e0 += frame[i] * frame[i];
  if (e0 < 1e-5) return null;

  let bestLag = -1;
  let bestNorm = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    let e1 = 0;
    let e2 = 0;
    const limit = frame.length - lag;
    for (let i = 0; i < limit; i++) {
      const a = frame[i];
      const b = frame[i + lag];
      sum += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const denom = Math.sqrt(e1 * e2) + 1e-10;
    const norm = sum / denom;
    if (norm > bestNorm) {
      bestNorm = norm;
      bestLag = lag;
    }
  }
  if (bestLag <= 0 || bestNorm < 0.35) return null;
  return VOICEPRINT_SAMPLE_RATE / bestLag;
}

export function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm < 1e-10) return vec.map(() => 0);
  return vec.map((v) => v / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na * nb);
  if (denom < 1e-10) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

export function extractVoiceprint(pcm: Float32Array): VoiceprintResult | null {
  const totalSec = pcm.length / VOICEPRINT_SAMPLE_RATE;
  if (pcm.length < FRAME_LEN * 4) return null;

  // Compute frame RMS energies for adaptive VAD floor
  const numFrames = Math.floor((pcm.length - FRAME_LEN) / HOP_LEN) + 1;
  const energies = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const start = f * HOP_LEN;
    let sum = 0;
    for (let i = 0; i < FRAME_LEN; i++) {
      const s = pcm[start + i];
      sum += s * s;
    }
    energies[f] = Math.sqrt(sum / FRAME_LEN);
  }
  const sorted = Array.from(energies).sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.15)] ?? 0;
  const peak = sorted[sorted.length - 1] ?? 0;
  const threshold = Math.max(0.004, Math.min(floor * 2.2, peak * 0.28), peak * 0.12);

  // Pre-emphasis filter
  const pre = new Float32Array(pcm.length);
  pre[0] = pcm[0];
  for (let i = 1; i < pcm.length; i++) pre[i] = pcm[i] - 0.97 * pcm[i - 1];

  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const power = new Float32Array(FFT_SIZE / 2 + 1);
  const melLog = new Float32Array(NUM_MELS);
  const rawFrame = new Float32Array(FRAME_LEN);

  const mfccFrames: Float32Array[] = [];
  const pitches: number[] = [];
  const centroids: number[] = [];
  const flatnessVals: number[] = [];

  for (let f = 0; f < numFrames; f++) {
    if (energies[f] < threshold) continue;
    const start = f * HOP_LEN;

    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FRAME_LEN; i++) {
      const sample = pcm[start + i];
      rawFrame[i] = sample;
      re[i] = pre[start + i] * HAMMING[i];
    }
    fftMagnitudeSq(re, im, power);

    // Mel filterbank log energies
    for (let m = 0; m < NUM_MELS; m++) {
      const flt = MEL_FILTERS[m];
      let e = 0;
      for (let k = 0; k < flt.weights.length; k++) {
        e += power[flt.start + k] * flt.weights[k];
      }
      melLog[m] = Math.log(Math.max(e, 1e-10));
    }

    // MFCC c1..c13 with gentle liftering emphasis on speaker-discriminative coefficients
    const mfcc = new Float32Array(NUM_MFCC);
    for (let c = 0; c < NUM_MFCC; c++) {
      const row = DCT_MATRIX[c];
      let sum = 0;
      for (let m = 0; m < NUM_MELS; m++) sum += melLog[m] * row[m];
      mfcc[c] = sum * (1 + 0.08 * c);
    }
    mfccFrames.push(mfcc);

    // Spectral centroid & flatness (normalized to 0..1 range)
    let pSum = 0;
    let wSum = 0;
    let logSum = 0;
    const bins = power.length;
    for (let k = 1; k < bins; k++) {
      const p = power[k];
      pSum += p;
      wSum += p * (k / bins);
      logSum += Math.log(p);
    }
    centroids.push(pSum > 1e-10 ? wSum / pSum : 0);
    const geomMean = Math.exp(logSum / (bins - 1));
    const arithMean = pSum / (bins - 1);
    flatnessVals.push(arithMean > 1e-10 ? geomMean / arithMean : 0);

    // Pitch F0 (every 2nd voiced frame for speed)
    if (f % 2 === 0) {
      const hz = estimatePitchHz(rawFrame);
      if (hz !== null) pitches.push(Math.log2(hz / 100)); // log-pitch octave scale
    }
  }

  const voicedSec = (mfccFrames.length * HOP_LEN) / VOICEPRINT_SAMPLE_RATE;
  if (mfccFrames.length < 15) return null;

  const means = new Array<number>(NUM_MFCC).fill(0);
  for (const frame of mfccFrames) {
    for (let c = 0; c < NUM_MFCC; c++) means[c] += frame[c];
  }
  for (let c = 0; c < NUM_MFCC; c++) means[c] /= mfccFrames.length;

  const stds = new Array<number>(NUM_MFCC).fill(0);
  for (const frame of mfccFrames) {
    for (let c = 0; c < NUM_MFCC; c++) {
      const d = frame[c] - means[c];
      stds[c] += d * d;
    }
  }
  for (let c = 0; c < NUM_MFCC; c++) stds[c] = Math.sqrt(stds[c] / mfccFrames.length);

  const statPair = (arr: number[], scale: number): [number, number] => {
    if (!arr.length) return [0, 0];
    let mu = 0;
    for (const v of arr) mu += v;
    mu /= arr.length;
    let va = 0;
    for (const v of arr) va += (v - mu) * (v - mu);
    return [mu * scale, Math.sqrt(va / arr.length) * scale];
  };

  // Weighted speaker vector (MFCC mean strongest, pitch & timbre stats reinforce separation)
  const [pitchMu, pitchStd] = statPair(pitches, 8.0);
  const [centMu, centStd] = statPair(centroids, 10.0);
  const [flatMu, flatStd] = statPair(flatnessVals, 10.0);

  const embedding = l2Normalize([
    ...means,
    ...stds.map((s) => s * 0.45),
    pitchMu,
    pitchStd,
    centMu,
    centStd,
    flatMu,
    flatStd,
  ]);

  const quality: VoiceprintResult['quality'] =
    voicedSec >= 2.0 ? 'good' : voicedSec >= MIN_ENROLL_VOICED_SEC ? 'ok' : 'low';

  return { embedding, voicedSec, totalSec, quality };
}

export function averageVoiceprints(existing: number[], next: number[], existingWeight = 1): number[] {
  const len = Math.min(existing.length, next.length);
  const merged = new Array<number>(len);
  for (let i = 0; i < len; i++) {
    merged[i] = existing[i] * existingWeight + next[i];
  }
  return l2Normalize(merged);
}

export function verifyVoiceprint(pcm: Float32Array, profile: VoiceprintProfile | null): VoiceVerifyOutcome {
  if (!profile) {
    return { checked: false, matched: true, score: 1, threshold: DEFAULT_VOICE_THRESHOLD, voicedSec: 0, ownerName: '', reason: 'not_enrolled' };
  }
  if (!profile.enabled) {
    return { checked: false, matched: true, score: 1, threshold: profile.threshold, voicedSec: 0, ownerName: profile.ownerName, reason: 'disabled' };
  }
  const res = extractVoiceprint(pcm);
  if (!res || res.voicedSec < MIN_VERIFY_VOICED_SEC) {
    return {
      checked: false,
      matched: true,
      score: 1,
      threshold: profile.threshold,
      voicedSec: res?.voicedSec ?? 0,
      ownerName: profile.ownerName,
      reason: 'insufficient_speech',
    };
  }
  const rawSim = cosineSimilarity(res.embedding, profile.embedding);
  // Clamp to intuitive 0..1 score
  const score = Math.max(0, Math.min(1, rawSim));
  return {
    checked: true,
    matched: score >= profile.threshold,
    score,
    threshold: profile.threshold,
    voicedSec: res.voicedSec,
    ownerName: profile.ownerName,
  };
}

/** Record a short 16 kHz mono float32 sample from the microphone for voiceprint enrollment. */
export async function recordVoiceSample(durationMs = 4000): Promise<Float32Array> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
  const ctx = new AudioContext();
  const procSrc = `
class Rec16k extends AudioWorkletProcessor {
  constructor() { super(); this.r = sampleRate / 16000; this.t = 0; this.p = 0; this.q = 0; this.o = []; }
  process(inputs) {
    const c = inputs[0] && inputs[0][0];
    if (!c) return true;
    const r = this.r, n = c.length, x = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const a = j > 0 ? c[j - 1] : this.p, b = c[j], d = j + 1 < n ? c[j + 1] : c[j];
      x[j] = r >= 2 ? (a + b + d) / 3 : b;
    }
    let t = this.t;
    while (t < n - 1) {
      const k = Math.floor(t), f = t - k, a = k < 0 ? this.q : x[k];
      this.o.push(a + (x[k + 1] - a) * f);
      t += r;
    }
    this.t = t - n; this.p = c[n - 1]; this.q = x[n - 1];
    if (this.o.length >= 640) {
      const out = Float32Array.from(this.o); this.o = [];
      this.port.postMessage(out, [out.buffer]);
    }
    return true;
  }
}
registerProcessor("navi-vp-rec", Rec16k);
`;
  const modUrl = URL.createObjectURL(new Blob([procSrc], { type: 'text/javascript' }));
  const chunks: Float32Array[] = [];
  let total = 0;
  try {
    await ctx.audioWorklet.addModule(modUrl);
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'navi-vp-rec');
    node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
      chunks.push(ev.data);
      total += ev.data.length;
    };
    src.connect(node);
    if (ctx.state === 'suspended') await ctx.resume();
    await new Promise((resolve) => window.setTimeout(resolve, durationMs));
    node.port.onmessage = null;
    node.disconnect();
  } finally {
    URL.revokeObjectURL(modUrl);
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
  }
  const merged = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}
