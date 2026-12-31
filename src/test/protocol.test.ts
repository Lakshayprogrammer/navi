import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildOfferBody,
  classifySignalingError,
  parseSignalingAnswer,
} from '../main/signaling';
import {
  buildSeiPayload,
  escapeRbspEmulationBytes,
  injectSkydiveSei,
  SKYDIVE_SEI_PREFIX,
} from '../protocol/h264Sei';

// Note: avoid importing Electron-dependent auth.ts directly in pure Node tests.
test('h264Sei builds 42-byte STIME payload matching og.java', () => {
  const payload = buildSeiPayload(1_700_000_000_500, 123_456_789n);
  assert.equal(payload.length, 42);
  assert.deepEqual(payload.subarray(0, 18), SKYDIVE_SEI_PREFIX);

  const view = new DataView(payload.buffer);
  assert.equal(view.getInt32(18, false), 1_700_000_000);
  // 500ms -> ceil(500 * 2^32 / 1000) = 0x80000000
  assert.equal(view.getUint32(22, false), 0x80000000);
  assert.equal(view.getBigInt64(26, false), 123_456_789n);
  assert.equal(view.getBigInt64(34, false), -(1n << 63n));
});

test('h264Sei escapes emulation prevention bytes', () => {
  const raw = Uint8Array.from([0, 0, 1, 0, 0, 3, 0, 0, 4]);
  const escaped = escapeRbspEmulationBytes(raw);
  assert.deepEqual(Array.from(escaped), [0, 0, 3, 1, 0, 0, 3, 3, 0, 0, 4]);
});

test('h264Sei injects SEI NAL before first VCL slice', () => {
  // SPS (type 7) followed by IDR slice (type 5)
  const frame = Uint8Array.from([
    0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f,
    0, 0, 0, 1, 0x65, 0x88, 0x84, 0x00,
  ]);
  const patched = injectSkydiveSei(frame, 1_700_000_000_000, 42n);
  assert.ok(patched);
  // First 8 bytes stay SPS
  assert.deepEqual(Array.from(patched.subarray(0, 8)), Array.from(frame.subarray(0, 8)));
  // Inserted SEI start code + NAL type 0x06
  assert.deepEqual(Array.from(patched.subarray(8, 13)), [0, 0, 0, 1, 0x06]);
  // Ends with original IDR slice
  assert.deepEqual(
    Array.from(patched.subarray(patched.length - 8)),
    Array.from(frame.subarray(8)),
  );
  // Non-VCL-only buffer returns null
  assert.equal(injectSkydiveSei(Uint8Array.from([0, 0, 0, 1, 0x67, 0x42]), 1000, 1n), null);
});

test('signaling offer body and answer parser match sh.java', () => {
  const body = buildOfferBody('v=0\r\n', true) as {
    session: { type: string; computer: { platform: string; drawing: { supported: string[] } } };
    transport: { type: string; dcid: number; sdp: string };
  };
  assert.equal(body.session.type, 'skydive');
  assert.equal(body.session.computer.platform, 'macos');
  assert.deepEqual(body.session.computer.drawing.supported, ['ink', 'annotations.clear']);
  assert.equal(body.transport.dcid, 0);

  const ans = parseSignalingAnswer({
    session: { id: 'sess_123' },
    transport: { type: 'webrtc', dcid: 0, sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n' },
  });
  assert.equal(ans.sessionId, 'sess_123');
  assert.throws(() => parseSignalingAnswer({ session: { id: '' }, transport: { type: 'webrtc', sdp: 'v=0' } }));
});

test('signaling error classifier matches rh.java', () => {
  assert.equal(classifySignalingError(403, ''), 'access');
  assert.equal(
    classifySignalingError(429, JSON.stringify({ error: { code: 'usage_limit_reached' } })),
    'usage_limit',
  );
  assert.equal(
    classifySignalingError(400, JSON.stringify({ error: { message: 'Skydive access required' } })),
    'entitlement',
  );
  assert.equal(
    classifySignalingError(400, JSON.stringify({ error: { message: 'invalid sdp payload' } })),
    'transport',
  );
});

test('reused protocol host handles session.created -> label -> move -> click -> hangup', async () => {
  const importEsm = new Function('specifier', 'return import(specifier)') as (
    specifier: string,
  ) => Promise<{
    SkydiveProtocolHost: new (cb: Record<string, unknown>) => {
      start(opts: { sessionId: string; task: string; ink: boolean }): Promise<void>;
      onFrame(meta: Record<string, unknown>): Promise<void>;
      onDataChannelMessage(raw: string): Promise<void>;
      close(): void;
    };
  }>;
  const hostUrl = pathToFileURL(path.resolve(__dirname, '..', 'protocol', 'host.mjs')).href;
  const { SkydiveProtocolHost } = await importEsm(hostUrl);

  const sent: Array<Record<string, unknown>> = [];
  const dispatched: Array<{ method: string; params: Record<string, unknown> }> = [];
  let ready = false;
  let ended: { isError: boolean } | null = null;

  const host = new SkydiveProtocolHost({
    voice: true,
    ink: true,
    onSend: (raw: string) => sent.push(JSON.parse(raw)),
    onReady: () => {
      ready = true;
    },
    onEnd: (info: { isError: boolean }) => {
      ended = info;
    },
    onDispatch: async (method: string, params: Record<string, unknown>) => {
      dispatched.push({ method, params });
      return true;
    },
  });

  await host.start({ sessionId: 'test-session-1', task: '', ink: true });
  await host.onDataChannelMessage(
    JSON.stringify({ type: 'session.created', session: { id: 'test-session-1' } }),
  );
  assert.equal(ready, true);

  await host.onFrame({
    frame_id: 1,
    width: 1280,
    height: 720,
    input_window: 1,
    input_video_capture_ntp_ms: 1000,
  });

  await host.onDataChannelMessage(
    JSON.stringify({
      type: 'computer.commands',
      batch_seq: 0,
      updates: [
        {
          op: 'ready',
          command_id: 'cmd-1',
          input_video_capture_ntp_ms: 1000,
          command: { type: 'computer.label', text: 'Hello from Dots' },
        },
        {
          op: 'ready',
          command_id: 'cmd-2',
          input_video_capture_ntp_ms: 1000,
          command: { type: 'computer.move', x: { absolute: 640 }, y: { absolute: 360 } },
        },
        {
          op: 'ready',
          command_id: 'cmd-3',
          input_video_capture_ntp_ms: 1000,
          command: { type: 'computer.click', button: 'left' },
        },
        {
          op: 'ready',
          command_id: 'cmd-4',
          input_video_capture_ntp_ms: 1000,
          command: { type: 'computer.hangup' },
        },
      ],
    }),
  );

  // Let queued async microtasks settle
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(dispatched[0]?.method, 'skydive_label');
  assert.equal(dispatched[0]?.params.text, 'Hello from Dots');
  assert.equal(dispatched[1]?.method, 'skydive_cursor');
  assert.equal(dispatched[2]?.method, 'click');
  assert.equal(sent.filter((m) => m.type === 'computer.command.results').length, 4);
  assert.equal(sent.filter((m) => m.type === 'session.close').length, 1);
  assert.ok(ended);
  assert.equal((ended as { isError: boolean }).isError, false);
});
