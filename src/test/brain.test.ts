import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NaviBrain, parseBrainResponse } from '../main/brain';
import { LocalAssistant } from '../main/localAssistant';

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
      apiKey: 'secret-test-key',
    });
    assert.equal(saved.hasApiKey, true);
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
