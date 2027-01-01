import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalAssistant } from '../main/localAssistant';
import { SkillStore } from '../main/skillStore';

test('SkillStore persists custom tasks and LocalAssistant teaches, runs, and forgets them', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-skills-'));
  const skillsPath = path.join(tmpDir, 'navi-skills.json');
  const notesPath = path.join(tmpDir, 'navi-notes.json');
  const opened: string[] = [];
  let syncCalls = 0;

  const store = new SkillStore(skillsPath);
  const assistant = new LocalAssistant({
    notesPath,
    skillStore: store,
    ollamaUrl: 'http://127.0.0.1:1',
    openExternal: async (url) => {
      opened.push(url);
    },
    refreshPreview: async () => {},
    dispatchDesktop: async () => true,
    onLabel: () => {},
    onLog: () => {},
    onSkillsChanged: () => {
      syncCalls += 1;
    },
    getStatusSummary: () => 'ok',
  });

  try {
    // Starter workflows pre-loaded
    assert.ok(store.list().length >= 3);

    // Teach a new multi-step task via natural text command
    const teach = await assistant.run('teach coding setup => open github; open docs; note Ready to code', 'desktop');
    assert.equal(teach.ok, true);
    assert.equal(syncCalls, 1);

    // Reload from disk verifies persistence
    const reloaded = new SkillStore(skillsPath);
    assert.ok(reloaded.match('coding setup'));

    // Run trained task via voice/text phrase
    const execRes = await assistant.run('Hey Navi, coding setup', 'phone');
    assert.equal(execRes.ok, true);
    assert.deepEqual(opened, ['https://github.com', 'https://docs.google.com']);
    assert.match((await assistant.run('notes', 'desktop')).message, /Ready to code/);

    // List & forget
    assert.match((await assistant.run('tasks', 'desktop')).message, /coding setup/);
    assert.equal((await assistant.run('forget coding setup', 'desktop')).ok, true);
    assert.equal(store.match('coding setup'), null);
    assert.equal(syncCalls, 2);
  } finally {
    assistant.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SkillStore re-seeds starter skills when file contains an empty array', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-skills-empty-'));
  const skillsPath = path.join(tmpDir, 'navi-skills.json');
  try {
    fs.writeFileSync(skillsPath, '[]', 'utf8');
    const store = new SkillStore(skillsPath);
    assert.equal(store.list().length, 8);
    const saved = JSON.parse(fs.readFileSync(skillsPath, 'utf8')) as unknown[];
    assert.equal(saved.length, 8);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
