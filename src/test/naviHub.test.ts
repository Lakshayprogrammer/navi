import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { NaviHub } from '../main/naviHub';
import type { ConnectedDevice, RemoteCommandPayload } from '../main/types';

test('NaviHub enforces PIN/token auth, serves PWA, blocks traversal, and syncs commands over WS', async () => {
  const mobileDir = path.resolve(__dirname, '..', 'mobile');
  const received: RemoteCommandPayload[] = [];
  let connectedDevices: ConnectedDevice[] = [];

  const hub = new NaviHub(
    mobileDir,
    {
      getSnapshot: () => ({
        sessionState: 'idle',
        muted: false,
        controlEnabled: false,
        signedIn: true,
        previewDataUrl: null,
        skills: [{ id: 's1', trigger: 'work mode', steps: ['open github', 'open gmail'] }],
        logs: [],
      }),
      onRemoteCommand: async (cmd) => {
        received.push(cmd);
        return { ok: true, message: 'Executed' };
      },
      onDevicesChanged: (devices) => {
        connectedDevices = devices;
      },
      onLog: () => {},
    },
    0,
  );

  try {
    const status = await hub.start();
    assert.equal(status.running, true);
    assert.match(status.pin ?? '', /^\d{6}$/);
    assert.match(status.qrDataUrl ?? '', /^data:image\/png;base64,/);
    assert.ok(status.pairUrl?.includes('/#pair='));

    const base = `http://127.0.0.1:${status.port}`;

    // Static PWA shell works
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Navi/);

    // Path traversal blocked
    const travRes = await fetch(`${base}/..%2fmain%2fnaviHub.js`);
    assert.ok(travRes.status === 403 || travRes.status === 404);

    // Unauthenticated API calls rejected
    assert.equal((await fetch(`${base}/api/state`)).status, 401);
    assert.equal(
      (
        await fetch(`${base}/api/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'hi' }),
        })
      ).status,
      401,
    );

    // Wrong PIN rejected
    const badPair = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '000000' }),
    });
    assert.equal(badPair.status, 401);

    // Correct PIN yields bearer token
    const goodPair = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: status.pin }),
    });
    assert.equal(goodPair.status, 200);
    const { token } = (await goodPair.json()) as { token: string };
    assert.ok(token.length >= 20);

    // Authenticated HTTP state works
    const stateRes = await fetch(`${base}/api/state`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(stateRes.status, 200);

    // Authenticated WebSocket connects, receives snapshot, sends command, gets ack
    const ws = new WebSocket(`ws://127.0.0.1:${status.port}/ws?token=${encodeURIComponent(token)}`);
    const msgs: Array<Record<string, unknown>> = [];

    await new Promise<void>((resolve, reject) => {
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        msgs.push(msg);
        if (msg.type === 'snapshot') {
          ws.send(JSON.stringify({ type: 'hello', name: 'Test Pixel' }));
          ws.send(JSON.stringify({ type: 'command', id: 'c1', text: 'Summarize my open doc' }));
        } else if (msg.type === 'ack') {
          resolve();
        }
      });
      ws.on('error', reject);
    });

    assert.equal(connectedDevices.length, 1);
    assert.equal(connectedDevices[0].name, 'Test Pixel');
    assert.equal(received.length, 1);
    assert.equal(received[0].source, 'phone');
    assert.equal(received[0].text, 'Summarize my open doc');
    assert.equal(msgs.find((m) => m.type === 'ack')?.ok, true);

    // Rotating pairing closes previous WebSocket and changes PIN
    const closedPromise = new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code));
    });
    const rotated = await hub.rotatePairing();
    assert.equal(await closedPromise, 4001);
    assert.notEqual(rotated.pairUrl, status.pairUrl);
    assert.equal((await fetch(`${base}/api/state`, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  } finally {
    hub.stop();
  }
});
