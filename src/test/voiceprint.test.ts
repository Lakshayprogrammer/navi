import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

interface VoiceprintModule {
  VOICEPRINT_DIM: number;
  VOICEPRINT_SAMPLE_RATE: number;
  DEFAULT_VOICE_THRESHOLD: number;
  extractVoiceprint: (pcm: Float32Array) => { embedding: number[]; voicedSec: number; quality: string } | null;
  cosineSimilarity: (a: number[], b: number[]) => number;
  averageVoiceprints: (a: number[], b: number[], w?: number) => number[];
  verifyVoiceprint: (
    pcm: Float32Array,
    profile: { enabled: boolean; ownerName: string; threshold: number; embedding: number[]; samples: number; enrolledAt: number } | null,
  ) => { checked: boolean; matched: boolean; score: number; threshold: number; voicedSec: number };
}

const importEsm = new Function('specifier', 'return import(specifier)') as (s: string) => Promise<VoiceprintModule>;

async function loadVp(): Promise<VoiceprintModule> {
  return importEsm(pathToFileURL(path.resolve(__dirname, '../renderer/voiceprint.js')).href);
}

function synthVoice(sr: number, f0: number, formants: number[], sec = 2.0, amp = 0.25): Float32Array {
  const n = Math.floor(sr * sec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const vib = 1 + 0.015 * Math.sin(2 * Math.PI * 5 * t);
    const env = 0.65 + 0.35 * Math.sin(2 * Math.PI * 3.2 * t);
    let sample = 0;
    for (let h = 1; h <= 18; h++) {
      const freq = f0 * vib * h;
      if (freq > 7200) break;
      let gain = 0.15 / h;
      for (const fm of formants) {
        const dist = (freq - fm) / 220;
        gain += Math.exp(-dist * dist);
      }
      sample += gain * Math.sin(2 * Math.PI * freq * t);
    }
    out[i] = Math.max(-1, Math.min(1, sample * amp * env * 0.25));
  }
  return out;
}

test('voiceprint matches same speaker and rejects distinct speaker', async () => {
  const vpMod = await loadVp();
  const sr = vpMod.VOICEPRINT_SAMPLE_RATE;
  const ownerEnroll = synthVoice(sr, 125, [520, 1450, 2550], 2.2, 0.26);
  const ownerVerify = synthVoice(sr, 128, [535, 1480, 2580], 1.4, 0.19);
  const stranger = synthVoice(sr, 235, [860, 2150, 3300], 1.5, 0.26);

  const vp = vpMod.extractVoiceprint(ownerEnroll);
  assert.ok(vp, 'should extract voiceprint from speech-like audio');
  assert.equal(vp.embedding.length, vpMod.VOICEPRINT_DIM);
  assert.equal(vp.quality, 'good');

  const profile = {
    enabled: true,
    ownerName: 'Lakshay',
    threshold: vpMod.DEFAULT_VOICE_THRESHOLD,
    embedding: vp.embedding,
    samples: 1,
    enrolledAt: Date.now(),
  };

  const ok = vpMod.verifyVoiceprint(ownerVerify, profile);
  assert.equal(ok.checked, true);
  assert.equal(ok.matched, true, `expected owner match, got score=${ok.score.toFixed(3)}`);

  const bad = vpMod.verifyVoiceprint(stranger, profile);
  assert.equal(bad.checked, true);
  assert.equal(bad.matched, false, `expected stranger reject, got score=${bad.score.toFixed(3)}`);
  assert.ok(ok.score > bad.score + 0.15);
});

test('voiceprint handles silence, disabled profile, and multi-sample averaging', async () => {
  const vpMod = await loadVp();
  const sr = vpMod.VOICEPRINT_SAMPLE_RATE;
  const silence = new Float32Array(sr * 1.5);
  assert.equal(vpMod.extractVoiceprint(silence), null);

  const a = vpMod.extractVoiceprint(synthVoice(sr, 130, [500, 1400, 2500], 1.5))!;
  const b = vpMod.extractVoiceprint(synthVoice(sr, 134, [520, 1440, 2540], 1.5))!;
  const avg = vpMod.averageVoiceprints(a.embedding, b.embedding, 1);
  assert.equal(avg.length, vpMod.VOICEPRINT_DIM);
  assert.ok(vpMod.cosineSimilarity(avg, a.embedding) > 0.9);

  const disabled = {
    enabled: false,
    ownerName: 'Lakshay',
    threshold: vpMod.DEFAULT_VOICE_THRESHOLD,
    embedding: avg,
    samples: 2,
    enrolledAt: Date.now(),
  };
  const pass = vpMod.verifyVoiceprint(synthVoice(sr, 260, [900, 2300, 3400], 1.5), disabled);
  assert.equal(pass.checked, false);
  assert.equal(pass.matched, true);
});
