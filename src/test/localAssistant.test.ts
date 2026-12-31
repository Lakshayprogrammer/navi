import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalAssistant } from '../main/localAssistant';

test('LocalAssistant runs zero-sign-in work commands, notes, search, open URL, and desktop dispatch', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-local-'));
  const desktopDir = path.join(tmpDir, 'Desktop');
  const naviDir = path.join(desktopDir, 'navi');
  fs.mkdirSync(naviDir, { recursive: true });
  const notesPath = path.join(tmpDir, 'notes.json');
  const opened: string[] = [];
  const openedPaths: string[] = [];
  const dispatched: Array<{ method: string; params: Record<string, unknown> }> = [];
  const labels: string[] = [];
  const replies: string[] = [];
  let refreshed = 0;

  const assistant = new LocalAssistant({
    notesPath,
    userHome: tmpDir,
    ollamaUrl: 'http://127.0.0.1:1', // ensure offline test doesn't hang on real Ollama
    openExternal: async (url) => {
      opened.push(url);
    },
    openPath: async (p) => {
      openedPaths.push(p);
      return '';
    },
    refreshPreview: async () => {
      refreshed += 1;
    },
    dispatchDesktop: async (method, params) => {
      dispatched.push({ method, params });
      return true;
    },
    onLabel: (text) => labels.push(text),
    onReply: (text) => replies.push(text),
    onLog: () => {},
    getStatusSummary: () => 'Mode: local | State: active | Control: READ-ONLY',
  });

  try {
    // greeting, time, date & spoken reply
    const greet = await assistant.run('Hello', 'desktop');
    assert.equal(greet.ok, true);
    assert.match(greet.message, /I am Navi/i);
    assert.ok(replies.length >= 1);
    assert.equal((await assistant.run('what time is it', 'desktop')).ok, true);

    // help & status
    assert.equal((await assistant.run('help', 'desktop')).ok, true);
    assert.match((await assistant.run('status', 'phone')).message, /Mode: local/);

    // folder opening (including typo "foldder" from screenshot!)
    assert.equal((await assistant.run('open navi folder', 'desktop')).ok, true);
    assert.equal(openedPaths[0], naviDir);
    assert.equal((await assistant.run('open navi foldder', 'desktop')).ok, true);
    assert.equal(openedPaths[1], naviDir);

    // play on YouTube
    assert.equal((await assistant.run('play lofi music', 'phone')).ok, true);
    assert.match(opened[0], /youtube\.com\/results\?search_query=lofi%20music/);

    // notes persistence
    assert.equal((await assistant.run('note Finish quarterly report', 'phone')).ok, true);
    assert.match((await assistant.run('notes', 'desktop')).message, /Finish quarterly report/);
    assert.equal((await assistant.run('clear notes', 'desktop')).ok, true);
    assert.match((await assistant.run('notes', 'desktop')).message, /No saved notes/);

    // preview refresh
    assert.equal((await assistant.run('screenshot', 'phone')).ok, true);
    assert.equal(refreshed, 1);

    // web search & URL shortcuts
    assert.equal((await assistant.run('search electron typescript', 'phone')).ok, true);
    assert.match(opened[1], /google\.com\/search\?q=electron%20typescript/);

    assert.equal((await assistant.run('open github', 'desktop')).ok, true);
    assert.equal(opened[2], 'https://github.com');

    // desktop commands route through DesktopAdapter (respecting read-only mode)
    assert.equal((await assistant.run('click 100,200', 'phone')).ok, true);
    assert.equal(dispatched[0]?.method, 'click');
    assert.equal(dispatched[0]?.params.x, 100);
    assert.equal(dispatched[0]?.params.y, 200);

    // unsafe shell injection refused
    assert.equal((await assistant.run('open calc && whoami', 'phone')).ok, false);
    assert.ok(labels.length > 0);
  } finally {
    assistant.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
