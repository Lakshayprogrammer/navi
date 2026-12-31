import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyzeLogEntries } from '../main/diagnostics';
import { LogStore, redactSecrets } from '../main/logStore';

test('redactSecrets scrubs API keys and Bearer tokens before writing logs', () => {
  const raw = 'Key nvapi-1234567890abcdefghij and sk-abcdefghijklmnopqrst and Bearer eyJhbGciOiJIUzI1NiJ9.abcdef';
  const safe = redactSecrets(raw);
  assert.equal(safe.includes('nvapi-1234567890'), false);
  assert.equal(safe.includes('sk-abcdefghijklmnop'), false);
  assert.equal(safe.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.match(safe, /REDACTED/);
});

test('LogStore persists redacted logs across restarts and clears cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-logstore-'));
  try {
    const store = new LogStore(tmpDir);
    store.append('info', 'Started Navi');
    store.append('error', 'Auth failed', 'Used nvapi-secretkey1234567890');
    const disk = fs.readFileSync(store.getPath(), 'utf8');
    assert.equal(disk.includes('secretkey1234567890'), false);

    const reloaded = new LogStore(tmpDir);
    assert.equal(reloaded.list().length, 2);
    assert.equal(reloaded.list()[1].level, 'error');

    reloaded.clear();
    assert.equal(reloaded.list().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('analyzeLogEntries detects timeouts, auth errors, stale tunnels, and unknown commands', () => {
  const res = analyzeLogEntries([
    { id: 1, ts: 1, level: 'error', title: 'Brain failed', detail: 'HTTP 401 unauthorized' },
    { id: 2, ts: 2, level: 'warn', title: 'Request timed out', detail: 'aborted after 35s' },
    { id: 3, ts: 3, level: 'warn', title: 'Connection failed', detail: 'shopzilla.trycloudflare.com' },
    { id: 4, ts: 4, level: 'warn', title: 'Unknown app: foo', detail: '' },
    { id: 5, ts: 5, level: 'warn', title: 'Unknown app: bar', detail: '' },
    { id: 6, ts: 6, level: 'cmd', title: 'Opened github', detail: '' },
  ]);
  assert.equal(res.errorCount, 1);
  assert.equal(res.warnCount, 4);
  assert.equal(res.cmdCount, 1);
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has('auth'));
  assert.ok(codes.has('timeout'));
  assert.ok(codes.has('tunnel'));
  assert.ok(codes.has('unknown'));
});
