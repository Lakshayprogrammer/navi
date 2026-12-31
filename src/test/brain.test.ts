import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NaviBrain, parseBrainResponse, PROVIDER_PRESETS } from '../main/brain';
import { LocalAssistant } from '../main/localAssistant';
import type { OverlayAnnotation } from '../main/types';

test('PROVIDER_PRESETS exposes free 2026 vision models including NVIDIA NIM and OmniRoute', () => {
  assert.equal(PROVIDER_PRESETS.nvidia.baseUrl, 'https://integrate.api.nvidia.com/v1');
  assert.equal(PROVIDER_PRESETS.nvidia.needsKey, true);
  assert.equal(PROVIDER_PRESETS.nvidia.supportsVision, true);
  assert.equal(PROVIDER_PRESETS.omniroute.baseUrl, 'http://127.0.0.1:20128/v1');
  assert.equal(PROVIDER_PRESETS.omniroute.needsKey, false);
  assert.equal(PROVIDER_PRESETS.gemini.defaultModel, 'gemini-2.5-flash');
  assert.equal(PROVIDER_PRESETS.gemini.supportsVision, true);
  assert.equal(PROVIDER_PRESETS.openrouter.defaultModel, 'openrouter/free');
  assert.equal(PROVIDER_PRESETS.ollama.needsKey, false);
});

test('NaviBrain retries OpenAI-compatible image request as text-only on HTTP 503', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-oai-retry-'));
  let calls = 0;
  let sawImageFirst = false;
  let sawImageSecond = false;

  const mock = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      calls += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ content: string | Array<{ type: string }> }>;
      };
      const hasImg = body.messages.some(
        (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'),
      );
      if (calls === 1) {
        sawImageFirst = hasImg;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'content safety screening is temporarily unavailable' } }));
        return;
      }
      sawImageSecond = hasImg;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '{"reply":"Online fallback OK","actions":[]}' } }] }));
    });
  });

  await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const port = (mock.address() as { port: number }).port;

  try {
    const brain = new NaviBrain(tmpDir);
    brain.saveConfig({
      enabled: true,
      provider: 'custom',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-vl',
      visionEnabled: true,
    });
    const result = await brain.think('Describe my screen', {
      imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });
    assert.equal(calls, 2);
    assert.equal(sawImageFirst, true);
    assert.equal(sawImageSecond, false);
    assert.equal(result?.reply, 'Online fallback OK');
  } finally {
    mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('NaviBrain retries Ollama without image when text-only model returns HTTP 400', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-ollama-retry-'));
  let calls = 0;
  let sawImageOnFirst = false;
  let sawImageOnSecond = false;

  const mockOllama = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      calls += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ images?: string[] }>;
      };
      const hasImages = body.messages.some((m) => Array.isArray(m.images) && m.images.length > 0);
      if (calls === 1) {
        sawImageOnFirst = hasImages;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'model does not support images' }));
        return;
      }
      sawImageOnSecond = hasImages;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: { content: '{"reply":"Text fallback OK","actions":[]}' } }));
    });
  });

  await new Promise<void>((resolve) => mockOllama.listen(0, '127.0.0.1', resolve));
  const port = (mockOllama.address() as { port: number }).port;

  try {
    const brain = new NaviBrain(tmpDir);
    brain.saveConfig({
      enabled: true,
      provider: 'ollama',
      baseUrl: `http://127.0.0.1:${port}`,
      model: 'qwen2.5:1.5b',
      visionEnabled: true,
    });
    const result = await brain.think('What is on my screen?', {
      imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });
    assert.equal(calls, 2);
    assert.equal(sawImageOnFirst, true);
    assert.equal(sawImageOnSecond, false);
    assert.equal(result?.reply, 'Text fallback OK');
  } finally {
    mockOllama.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LocalAssistant emits Skydive normalized screen annotations (circle, highlight, arrow, clear)', async () => {
  const annotations: OverlayAnnotation[] = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-annot-'));
  const assistant = new LocalAssistant({
    notesPath: path.join(tmpDir, 'notes.json'),
    openExternal: async () => {},
    refreshPreview: async () => {},
    dispatchDesktop: async () => true,
    onLabel: () => {},
    onAnnotate: (a) => annotations.push(a),
    onLog: () => {},
    getStatusSummary: () => 'ok',
  });
  try {
    assert.equal((await assistant.run('circle 500,300,45 Click here', 'desktop')).ok, true);
    assert.deepEqual(annotations[0], {
      kind: 'circle',
      x: 500,
      y: 300,
      r: 45,
      label: 'Click here',
      normalized: true,
    });
    assert.equal((await assistant.run('highlight 100,100,250,80 Settings', 'desktop')).ok, true);
    assert.equal(annotations[1].kind, 'highlight');
    assert.equal((await assistant.run('arrow 200,200,450,350 Look', 'desktop')).ok, true);
    assert.equal(annotations[2].kind, 'arrow');
    assert.equal((await assistant.run('clear annotations', 'desktop')).ok, true);
    assert.deepEqual(annotations[3], { kind: 'clear' });
  } finally {
    assistant.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseBrainResponse handles raw JSON, fenced JSON, and plain text fallback', () => {
  assert.deepEqual(
    parseBrainResponse('{"reply":"Opening GitHub!","actions":["open github","timer 10m"]}'),
    { reply: 'Opening GitHub!', actions: ['open github', 'timer 10m'] },
  );
  assert.deepEqual(
    parseBrainResponse('```json\n{"reply":"Done","actions":["scroll down"]}\n```'),
    { reply: 'Done', actions: ['scroll down'] },
  );
  assert.deepEqual(parseBrainResponse('Plain text answer from model'), {
    reply: 'Plain text answer from model',
    actions: [],
  });
});

test('NaviBrain connects to OpenAI-compatible server, encrypts key, remembers context, and triggers safe actions', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-brain-'));
  let seenAuth = '';
  let seenMessages = 0;

  const mockServer = http.createServer((req, res) => {
    seenAuth = String(req.headers.authorization ?? '');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>;
      };
      seenMessages = body.messages.length;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'mock-brain-1',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: 'Starting your study session.',
                  actions: ['open github', 'note Study session active'],
                }),
              },
            },
          ],
        }),
      );
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = (mockServer.address() as { port: number }).port;

  const opened: string[] = [];
  const replies: string[] = [];

  try {
    const brain = new NaviBrain(tmpDir, {
      isAvailable: () => true,
      encrypt: (plain) => Buffer.from(`ENC:${plain}`, 'utf8'),
      decrypt: (data) => data.toString('utf8').replace(/^ENC:/, ''),
    });

    const saved = brain.saveConfig({
      enabled: true,
      provider: 'custom',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-brain-1',
      visionEnabled: true,
      apiKey: 'secret-test-key',
    });
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.visionEnabled, true);
    // Secret is encrypted on disk, never plaintext JSON
    assert.equal(fs.readFileSync(path.join(tmpDir, 'navi-brain.json'), 'utf8').includes('secret-test-key'), false);

    const assistant = new LocalAssistant({
      notesPath: path.join(tmpDir, 'notes.json'),
      brain,
      openExternal: async (url) => {
        opened.push(url);
      },
      refreshPreview: async () => {},
      dispatchDesktop: async () => true,
      onLabel: () => {},
      onReply: (t) => replies.push(t),
      onLog: () => {},
      getStatusSummary: () => 'ok',
    });

    const res = await assistant.run('I want to start studying on GitHub', 'desktop');
    assert.equal(res.ok, true);
    assert.equal(seenAuth, 'Bearer secret-test-key');
    assert.deepEqual(opened, ['https://github.com']);
    assert.equal(replies[0], 'Starting your study session.');
    assert.match((await assistant.run('notes', 'desktop')).message, /Study session active/);

    // Follow-up carries previous memory turns
    await brain.think('Make that shorter');
    assert.ok(seenMessages >= 4);

    brain.clearMemory();
    await brain.think('Fresh start');
    assert.equal(seenMessages, 2);
  } finally {
    mockServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
