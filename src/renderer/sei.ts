// Browser-safe copy of protocol/h264Sei.ts (exact port of Joyride og.java).
const SKYDIVE_SEI_PREFIX = Uint8Array.from([
  0x05, 0x28,
  0x76, 0x8b, 0xb5, 0x8b, 0x6d, 0x65, 0x47, 0x3f,
  0xa6, 0x8d, 0x53, 0x54, 0x49, 0x4d, 0x45, 0x03,
]);

const INT64_MIN = -(1n << 63n);

function findFirstVclSliceOffset(frame: Uint8Array): number {
  const limit = frame.length - 3;
  for (let i = 0; i < limit; i++) {
    if (frame[i] === 0 && frame[i + 1] === 0 && frame[i + 2] === 1) {
      const nalType = frame[i + 3] & 0x1f;
      if (nalType >= 1 && nalType <= 5) {
        return i > 0 && frame[i - 1] === 0 ? i - 1 : i;
      }
    }
  }
  return -1;
}

function escapeRbsp(raw: Uint8Array): Uint8Array {
  const out: number[] = [];
  let zeroRun = 0;
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i];
    if (zeroRun === 2 && b <= 3) {
      out.push(3);
      zeroRun = 0;
    }
    out.push(b);
    zeroRun = b === 0 ? zeroRun + 1 : 0;
  }
  return Uint8Array.from(out);
}

export function injectSkydiveSei(
  frame: Uint8Array,
  ntpMs: number,
  monotonicNs: bigint,
): Uint8Array | null {
  const sliceOffset = findFirstVclSliceOffset(frame);
  if (sliceOffset < 0) return null;

  const seiRaw = new Uint8Array(42);
  seiRaw.set(SKYDIVE_SEI_PREFIX, 0);
  const view = new DataView(seiRaw.buffer);
  const wholeSec = Math.floor(ntpMs / 1000) | 0;
  const remMs = ((ntpMs % 1000) + 1000) % 1000;
  const frac = Math.floor((remMs * 4294967296 + 999) / 1000) >>> 0;
  view.setInt32(18, wholeSec, false);
  view.setUint32(22, frac, false);
  view.setBigInt64(26, monotonicNs, false);
  view.setBigInt64(34, INT64_MIN, false);

  const escaped = escapeRbsp(seiRaw);
  const out = new Uint8Array(frame.length + 5 + escaped.length + 1);
  let pos = 0;
  out.set(frame.subarray(0, sliceOffset), pos);
  pos += sliceOffset;
  out[pos++] = 0;
  out[pos++] = 0;
  out[pos++] = 0;
  out[pos++] = 1;
  out[pos++] = 0x06;
  out.set(escaped, pos);
  pos += escaped.length;
  out[pos++] = 0x80;
  out.set(frame.subarray(sliceOffset), pos);
  return out;
}
