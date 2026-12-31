// Exact port of Joyride og.java:
// Injects an H.264 SEI user_data_unregistered NAL unit carrying Skydive's
// "STIME\x03" UUID header, NTP timestamp (sec + 32-bit fraction), monotonic
// timestamp (int64), and Long.MIN_VALUE sentinel right before the first VCL
// slice NAL (types 1..5).

export const SKYDIVE_SEI_PREFIX = Uint8Array.from([
  0x05, 0x28,
  0x76, 0x8b, 0xb5, 0x8b, 0x6d, 0x65, 0x47, 0x3f,
  0xa6, 0x8d, 0x53, 0x54, 0x49, 0x4d, 0x45, 0x03,
]);

const INT64_MIN = -(1n << 63n);

export function buildSeiPayload(ntpMs: number, monotonicNs: bigint): Uint8Array {
  const payload = new Uint8Array(42);
  payload.set(SKYDIVE_SEI_PREFIX, 0);

  const view = new DataView(payload.buffer);
  const wholeSec = Math.floor(ntpMs / 1000) | 0;
  const remMs = ((ntpMs % 1000) + 1000) % 1000;
  const frac = Math.floor((remMs * 4294967296 + 999) / 1000) >>> 0;

  view.setInt32(18, wholeSec, false);
  view.setUint32(22, frac, false);
  view.setBigInt64(26, monotonicNs, false);
  view.setBigInt64(34, INT64_MIN, false);
  return payload;
}

export function findFirstVclSliceOffset(frame: Uint8Array): number {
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

export function escapeRbspEmulationBytes(raw: Uint8Array): Uint8Array {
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

/**
 * Returns a new Annex-B H.264 buffer with the Skydive TIME SEI NAL inserted
 * before the first VCL slice. Returns null if no VCL slice start code exists.
 */
export function injectSkydiveSei(
  frame: Uint8Array,
  ntpMs: number,
  monotonicNs: bigint,
): Uint8Array | null {
  const sliceOffset = findFirstVclSliceOffset(frame);
  if (sliceOffset < 0) return null;

  const seiRaw = buildSeiPayload(ntpMs, monotonicNs);
  const seiEscaped = escapeRbspEmulationBytes(seiRaw);

  // [prefix][00 00 00 01 06][seiEscaped][80][rest]
  const seiNalLen = 5 + seiEscaped.length + 1;
  const result = new Uint8Array(frame.length + seiNalLen);

  let pos = 0;
  result.set(frame.subarray(0, sliceOffset), pos);
  pos += sliceOffset;

  result[pos++] = 0x00;
  result[pos++] = 0x00;
  result[pos++] = 0x00;
  result[pos++] = 0x01;
  result[pos++] = 0x06; // SEI NAL unit type

  result.set(seiEscaped, pos);
  pos += seiEscaped.length;

  result[pos++] = 0x80; // RBSP trailing stop bit
  result.set(frame.subarray(sliceOffset), pos);
  return result;
}
