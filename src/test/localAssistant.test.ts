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
    resolveYouTubeVideo: async () => 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1',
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
    // wake words ("hay navi", "navi", "ok navi", "hello navi")
    for (const wake of ['navi', 'hay navi', 'hey navi', 'ok navi', 'okay navi', 'hello navi', 'hi navi']) {
      const wRes = await assistant.run(wake, 'desktop');
      assert.equal(wRes.ok, true);
      assert.match(wRes.message, /listening/i);
    }
    assert.equal((await assistant.run('hay navi status', 'desktop')).ok, true);
    assert.equal((await assistant.run('ok navi what time is it', 'phone')).ok, true);
    assert.equal((await assistant.run('hello navi status', 'phone')).ok, true);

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

    // play on YouTube auto-resolves watch URL
    assert.equal((await assistant.run('play lofi music for me', 'phone')).ok, true);
    assert.equal(opened[0], 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1');

    // 1-phrase voice actions: scroll, media, browser tabs, dictation
    assert.equal((await assistant.run('scroll down', 'desktop')).ok, true);
    assert.equal(dispatched[dispatched.length - 1]?.method, 'skydive_scroll');
    assert.equal(dispatched[dispatched.length - 1]?.params.dy, -600);

    assert.equal((await assistant.run('new tab', 'desktop')).ok, true);
    assert.equal(dispatched[dispatched.length - 1]?.params.key, 'ctrl+t');

    assert.equal((await assistant.run('close tap', 'desktop')).ok, true);
    assert.equal(dispatched[dispatched.length - 1]?.params.key, 'ctrl+w');

    assert.equal((await assistant.run('pause', 'desktop')).ok, true);
    assert.equal(dispatched[dispatched.length - 1]?.params.key, 'media_play_pause');

    assert.equal((await assistant.run('volume up', 'desktop')).ok, true);
    assert.equal(dispatched[dispatched.length - 1]?.params.key, 'volume_up');

    assert.equal((await assistant.run('write hello world', 'desktop')).ok, true);
    assert.equal(dispatched[dispatched.length - 1]?.method, 'type_text');
    assert.equal(dispatched[dispatched.length - 1]?.params.text, 'hello world');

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
    assert.equal(dispatched[dispatched.length - 1]?.method, 'click');
    assert.equal(dispatched[dispatched.length - 1]?.params.x, 100);
    assert.equal(dispatched[dispatched.length - 1]?.params.y, 200);

    // unsafe shell injection refused
    assert.equal((await assistant.run('open calc && whoami', 'phone')).ok, false);
    assert.ok(labels.length > 0);
  } finally {
    assistant.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
