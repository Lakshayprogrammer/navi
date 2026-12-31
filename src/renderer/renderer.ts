import { injectSkydiveSei } from './sei.js';
import type {
  BrainConfigInfo,
  BrainProvider,
  ConnectedDevice,
  DisplaySourceInfo,
  LogEntry,
  NaviSkillInfo,
  PhoneHubStatus,
  SessionState,
  TunnelStatusInfo,
} from './env.js';

const BRAIN_PRESETS: Record<BrainProvider, { baseUrl: string; model: string }> = {
  ollama: { baseUrl: 'http://127.0.0.1:11434', model: 'auto' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash' },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  custom: { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model' },
};

interface EncodedVideoChunkLike {
  data: ArrayBuffer;
  timestamp: number;
}

interface EncodedSenderLike extends RTCRtpSender {
  createEncodedStreams?: () => {
    readable: ReadableStream<EncodedVideoChunkLike>;
    writable: WritableStream<EncodedVideoChunkLike>;
  };
}

const api = window.dots;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const headerOrb = $('headerOrb');
const brainBadge = $('brainBadge');
const phoneBadge = $('phoneBadge');
const authBadge = $('authBadge');
const btnSignIn = $<HTMLButtonElement>('btnSignIn');
const btnSwitchAccount = $<HTMLButtonElement>('btnSwitchAccount');
const btnSignOut = $<HTMLButtonElement>('btnSignOut');
const statePill = $('statePill');
const modeSelect = $<HTMLSelectElement>('modeSelect');
const sourceSelect = $<HTMLSelectElement>('sourceSelect');
const btnRefreshSources = $<HTMLButtonElement>('btnRefreshSources');
const sourcePreview = $<HTMLImageElement>('sourcePreview');
const sourceMeta = $('sourceMeta');
const taskInput = $<HTMLTextAreaElement>('taskInput');
const chkSpeak = $<HTMLInputElement>('chkSpeak');
const chkInk = $<HTMLInputElement>('chkInk');
const chkMuted = $<HTMLInputElement>('chkMuted');
const chkControl = $<HTMLInputElement>('chkControl');
const safetyNotice = $('safetyNotice');
const btnStart = $<HTMLButtonElement>('btnStart');
const btnMute = $<HTMLButtonElement>('btnMute');
const btnStop = $<HTMLButtonElement>('btnStop');
const btnClearLog = $<HTMLButtonElement>('btnClearLog');
const btnToggleHub = $<HTMLButtonElement>('btnToggleHub');
const btnToggleTunnel = $<HTMLButtonElement>('btnToggleTunnel');
const btnRotateHub = $<HTMLButtonElement>('btnRotateHub');
const hubIdle = $('hubIdle');
const hubActive = $('hubActive');
const hubQr = $<HTMLImageElement>('hubQr');
const hubUrl = $('hubUrl');
const hubPin = $('hubPin');
const hubPhones = $('hubPhones');
const hubDevices = $('hubDevices');
const btnCopyUrl = $<HTMLButtonElement>('btnCopyUrl');
const btnCopyPin = $<HTMLButtonElement>('btnCopyPin');
const btnCopyTunnel = $<HTMLButtonElement>('btnCopyTunnel');
const skillCount = $('skillCount');
const chkBrainEnabled = $<HTMLInputElement>('chkBrainEnabled');
const brainProvider = $<HTMLSelectElement>('brainProvider');
const brainModel = $<HTMLInputElement>('brainModel');
const brainBaseUrl = $<HTMLInputElement>('brainBaseUrl');
const brainApiKey = $<HTMLInputElement>('brainApiKey');
const btnSaveBrain = $<HTMLButtonElement>('btnSaveBrain');
const btnTestBrain = $<HTMLButtonElement>('btnTestBrain');
const btnClearMemory = $<HTMLButtonElement>('btnClearMemory');
const brainStatus = $('brainStatus');
const skillTrigger = $<HTMLInputElement>('skillTrigger');
const skillSteps = $<HTMLTextAreaElement>('skillSteps');
const btnSaveSkill = $<HTMLButtonElement>('btnSaveSkill');
const skillList = $('skillList');
const followUpInput = $<HTMLInputElement>('followUpInput');
const btnSendFollowUp = $<HTMLButtonElement>('btnSendFollowUp');
const logList = $('logList');
const remoteAudio = $<HTMLAudioElement>('remoteAudio');

let hubRunning = false;
let tunnelRunning = false;
let lastHubStatus: PhoneHubStatus | null = null;
let currentMode: 'local' | 'skydive' = 'local';

let sources: DisplaySourceInfo[] = [];
let sessionState: SessionState = 'idle';
let pc: RTCPeerConnection | null = null;
let dc: DataChannel | null = null;
let screenStream: MediaStream | null = null;
let micStream: MediaStream | null = null;
let micTrack: MediaStreamTrack | null = null;
let muted = false;
let frameSeq = 0;
let lastFrameMetaAt = 0;
let inputWindow = 1;
let sessionTimer: number | null = null;

type DataChannel = RTCDataChannel;

function appendLog(entry: LogEntry): void {
  const empty = logList.querySelector('.log-empty');
  if (empty) empty.remove();

  const item = document.createElement('div');
  item.className = `log-item ${entry.level}`;

  const head = document.createElement('div');
  head.className = 'head';
  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = entry.title;
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = new Date(entry.ts).toLocaleTimeString();
  head.append(title, time);
  item.append(head);

  if (entry.detail) {
    const detail = document.createElement('div');
    detail.className = 'detail';
    detail.textContent = entry.detail;
    item.append(detail);
  }

  logList.append(item);
  while (logList.children.length > 250) {
    logList.firstElementChild?.remove();
  }
  logList.scrollTop = logList.scrollHeight;
}

function setState(next: SessionState): void {
  sessionState = next;
  api.setSessionState(next);

  const labelMap: Record<SessionState, string> = {
    idle: 'Idle',
    signing_in: 'Signing in…',
    connecting: 'Connecting…',
    active: 'Active',
    stopping: 'Stopping…',
    error: 'Error',
  };
  statePill.textContent = labelMap[next];
  statePill.className = `state-pill ${next}`;
  headerOrb.classList.toggle('active', next === 'connecting' || next === 'active');

  const running = next === 'connecting' || next === 'active';
  btnStart.hidden = running;
  btnStop.hidden = !running;
  btnMute.disabled = !running || (currentMode !== 'local' && !micTrack);
  sourceSelect.disabled = running;
  taskInput.disabled = running;
  chkInk.disabled = running;
}

function updateMuteUi(): void {
  api.setMuted(muted);
  btnMute.textContent = muted ? 'Unmute Mic' : 'Mute Mic';
  if (micTrack) micTrack.enabled = !muted;
}

function updateControlUi(enabled: boolean): void {
  chkControl.checked = enabled;
  safetyNotice.classList.toggle('warn', enabled);
  safetyNotice.innerHTML = enabled
    ? '<strong>Desktop control ENABLED:</strong> Assistant commands will move your mouse, click, scroll, and type on the selected display. Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> anytime to stop.'
    : '<strong>Read-only mode active:</strong> Incoming mouse and keyboard commands are decoded and logged below without moving your cursor or typing. Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> anytime to emergency-stop.';
}

async function refreshAuth(): Promise<void> {
  const status = await api.getAuthStatus();
  if (status.signedIn) {
    authBadge.textContent = status.accountId ? `Signed in · ${status.accountId.slice(0, 10)}…` : 'Signed in';
    authBadge.className = 'badge ok';
    btnSignIn.hidden = true;
    btnSwitchAccount.hidden = false;
    btnSignOut.hidden = false;
  } else {
    authBadge.textContent = currentMode === 'local' ? 'No sign-in needed' : 'Signed out';
    authBadge.className = currentMode === 'local' ? 'badge ok' : 'badge';
    btnSignIn.hidden = false;
    btnSwitchAccount.hidden = true;
    btnSignOut.hidden = true;
  }
}

async function refreshSources(): Promise<void> {
  sources = await api.listSources();
  const prev = sourceSelect.value;
  sourceSelect.innerHTML = '';
  for (const src of sources) {
    const opt = document.createElement('option');
    opt.value = src.id;
    opt.textContent = `${src.name} (${src.width}×${src.height})`;
    sourceSelect.append(opt);
  }
  if (prev && sources.some((s) => s.id === prev)) {
    sourceSelect.value = prev;
  }
  updatePreview();
}

function updatePreview(): void {
  const chosen = sources.find((s) => s.id === sourceSelect.value) ?? sources[0];
  if (!chosen) {
    sourcePreview.removeAttribute('src');
    sourceMeta.textContent = 'No display';
    return;
  }
  sourcePreview.src = chosen.thumbnailDataUrl;
  sourceMeta.textContent = `${chosen.width}×${chosen.height}`;
  api.pushPreview(chosen.thumbnailDataUrl);
}

function updateHubUi(status: PhoneHubStatus): void {
  lastHubStatus = status;
  hubRunning = status.running;
  btnToggleHub.textContent = status.running ? 'Stop Hub' : 'Pair Phone';
  btnToggleHub.classList.toggle('stop', status.running);
  btnToggleHub.classList.toggle('primary', !status.running);
  btnRotateHub.hidden = !status.running;
  hubIdle.hidden = status.running;
  hubActive.hidden = !status.running;

  if (status.running) {
    if (status.qrDataUrl && !tunnelRunning) hubQr.src = status.qrDataUrl;
    if (!tunnelRunning) hubUrl.textContent = status.url ?? '—';
    hubPin.textContent = status.pin ?? '------';
    renderDevices(status.devices ?? []);
  } else {
    renderDevices([]);
    phoneBadge.textContent = 'Phone off';
    phoneBadge.className = 'badge';
  }
}

function updateTunnelUi(info: TunnelStatusInfo): void {
  tunnelRunning = info.running && Boolean(info.url);
  btnToggleTunnel.textContent = tunnelRunning ? 'Stop HTTPS Tunnel' : 'Mobile Data (HTTPS)';
  btnToggleTunnel.classList.toggle('stop', tunnelRunning);
  btnToggleTunnel.classList.toggle('ghost', !tunnelRunning);
  if (tunnelRunning && info.url) {
    hubUrl.textContent = info.url;
    if (info.qrDataUrl) hubQr.src = info.qrDataUrl;
    phoneBadge.textContent = 'Online (HTTPS)';
    phoneBadge.className = 'badge ok';
  } else if (lastHubStatus?.running) {
    hubUrl.textContent = lastHubStatus.url ?? '—';
    if (lastHubStatus.qrDataUrl) hubQr.src = lastHubStatus.qrDataUrl;
  }
}

function renderDevices(devices: ConnectedDevice[]): void {
  hubPhones.textContent = `${devices.length} phone(s) connected`;
  hubDevices.innerHTML = '';
  for (const d of devices) {
    const chip = document.createElement('span');
    chip.className = 'device-chip';
    chip.textContent = d.name;
    hubDevices.append(chip);
  }
  if (hubRunning) {
    phoneBadge.textContent = devices.length > 0 ? `Phone (${devices.length})` : 'Phone ready';
    phoneBadge.className = devices.length > 0 ? 'badge ok' : 'badge';
  }
}

function renderSkills(skills: NaviSkillInfo[]): void {
  skillCount.textContent = `${skills.length} task(s)`;
  skillList.innerHTML = '';
  for (const skill of skills) {
    const row = document.createElement('div');
    row.className = 'skill-item';

    const meta = document.createElement('div');
    meta.className = 'meta';
    const trig = document.createElement('div');
    trig.className = 'trigger';
    trig.textContent = `"${skill.trigger}"`;
    const steps = document.createElement('div');
    steps.className = 'steps';
    steps.textContent = skill.steps.join(' → ');
    meta.append(trig, steps);

    const actions = document.createElement('div');
    actions.className = 'skill-actions';
    const runBtn = document.createElement('button');
    runBtn.className = 'btn primary small';
    runBtn.textContent = 'Run';
    runBtn.addEventListener('click', () => void api.runSkill(skill.trigger));
    const delBtn = document.createElement('button');
    delBtn.className = 'btn ghost small';
    delBtn.textContent = '✕';
    delBtn.title = 'Delete trained task';
    delBtn.addEventListener('click', () => void api.deleteSkill(skill.id));
    actions.append(runBtn, delBtn);

    row.append(meta, actions);
    skillList.append(row);
  }
}

function attachVideoSeiTransform(
  sender: RTCRtpSender,
  getDims: () => { width: number; height: number },
): void {
  const encSender = sender as EncodedSenderLike;
  if (typeof encSender.createEncodedStreams !== 'function') {
    api.log('warn', 'Insertable streams unavailable', 'H.264 SEI timing injection skipped; frames still stream.');
    return;
  }

  let streams: ReturnType<NonNullable<EncodedSenderLike['createEncodedStreams']>>;
  try {
    streams = encSender.createEncodedStreams();
  } catch (err) {
    api.log('warn', 'Could not attach H.264 SEI transform', String(err));
    return;
  }

  const transformer = new TransformStream<EncodedVideoChunkLike, EncodedVideoChunkLike>({
    transform(chunk, controller) {
      const nowMs = Date.now();
      const monoNs = BigInt(Math.floor(performance.now() * 1_000_000));
      const input = new Uint8Array(chunk.data);
      const patched = injectSkydiveSei(input, nowMs, monoNs);
      if (patched) {
        chunk.data = patched.buffer.slice(patched.byteOffset, patched.byteOffset + patched.byteLength) as ArrayBuffer;
      }

      // Report frame metadata into the reused protocol engine (throttled lightly to ~15fps)
      if (nowMs - lastFrameMetaAt >= 60) {
        lastFrameMetaAt = nowMs;
        const { width, height } = getDims();
        if (width > 0 && height > 0) {
          api.sendFrameMeta({
            frame_id: ++frameSeq,
            width,
            height,
            input_window: inputWindow,
            input_video_capture_ntp_ms: nowMs,
          });
        }
      }

      controller.enqueue(chunk);
    },
  });

  streams.readable.pipeThrough(transformer).pipeTo(streams.writable).catch(() => {
    // Expected when sender closes
  });
}

function waitForIceGatheringComplete(peer: RTCPeerConnection, timeoutMs = 5000): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(done, timeoutMs);
    function done() {
      window.clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    }
    function onChange() {
      if (peer.iceGatheringState === 'complete') done();
    }
    peer.addEventListener('icegatheringstatechange', onChange);
  });
}

async function stopSession(reason?: string): Promise<void> {
  if (sessionTimer !== null) {
    window.clearTimeout(sessionTimer);
    sessionTimer = null;
  }
  if (pc || dc || screenStream || micStream) {
    setState('stopping');
  }
  try {
    dc?.close();
  } catch {
    // ignore
  }
  dc = null;
  try {
    pc?.close();
  } catch {
    // ignore
  }
  pc = null;
  screenStream?.getTracks().forEach((t) => t.stop());
  screenStream = null;
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  micTrack = null;
  remoteAudio.srcObject = null;

  await api.stopProtocol(reason);
  setState('idle');
}

async function startSession(): Promise<void> {
  const sourceId = sourceSelect.value;
  if (!sourceId) {
    api.log('warn', 'Select a display to share.');
    return;
  }

  const task = taskInput.value.trim();

  // Local mode: zero sign-in required + offline Windows voice!
  if (currentMode === 'local') {
    muted = chkMuted.checked;
    setState('connecting');
    await api.startLocal({ sourceId, task, muted });
    setState('active');
    updateMuteUi();
    return;
  }

  const auth = await api.getAuthStatus();
  if (!auth.signedIn) {
    api.log('warn', 'ChatGPT Skydive mode requires sign-in. Switch to Local mode (No Sign-In) or click Optional Sign-in.');
    return;
  }
  const voice = task === '';
  const ink = chkInk.checked;
  muted = chkMuted.checked;
  frameSeq = 0;
  lastFrameMetaAt = 0;
  inputWindow += 1;

  setState('connecting');
  api.log('info', voice ? 'Starting Live Voice session…' : 'Starting typed task session…', task || undefined);

  try {
    // 1. Capture screen
    screenStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth: 1280,
          maxHeight: 720,
          maxFrameRate: 15,
        },
      } as MediaTrackConstraints,
    });
    const videoTrack = screenStream.getVideoTracks()[0];
    if (!videoTrack) throw new Error('No desktop video track captured.');

    // 2. Capture microphone for Live Voice
    if (voice) {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      micTrack = micStream.getAudioTracks()[0] ?? null;
      if (micTrack) micTrack.enabled = !muted;
    }

    // 3. Build WebRTC PeerConnection with Insertable Streams (matches Joyride mh.java)
    const peer = new RTCPeerConnection({
      bundlePolicy: 'max-bundle',
      iceServers: [],
      encodedInsertableStreams: true,
    } as RTCConfiguration);
    pc = peer;

    peer.ontrack = (event) => {
      if (event.track.kind === 'audio') {
        remoteAudio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        remoteAudio.play().catch(() => {});
      }
    };

    peer.onconnectionstatechange = () => {
      const state = peer.connectionState;
      if (state === 'disconnected') {
        api.interruptProtocol();
        api.log('warn', 'WebRTC disconnected; waiting for recovery…');
      } else if (state === 'failed' || state === 'closed') {
        if (sessionState === 'connecting' || sessionState === 'active') {
          void stopSession(`WebRTC peer ${state}`);
        }
      }
    };

    if (micTrack && micStream) {
      peer.addTransceiver(micTrack, { direction: 'sendrecv', streams: [micStream] });
    } else {
      peer.addTransceiver('audio', { direction: 'sendonly' });
    }

    const videoTransceiver = peer.addTransceiver(videoTrack, {
      direction: 'sendonly',
      streams: [screenStream],
    });

    // Prefer H.264 (Joyride requires H.264 for SEI TIME injection)
    const caps = RTCRtpSender.getCapabilities?.('video');
    const h264Codecs = caps?.codecs.filter((c) => c.mimeType.toLowerCase() === 'video/h264') ?? [];
    if (h264Codecs.length > 0 && typeof videoTransceiver.setCodecPreferences === 'function') {
      videoTransceiver.setCodecPreferences(h264Codecs);
    }

    // Cap video bitrate at 1.5 Mbps (matches Joyride mh.java)
    const senderParams = videoTransceiver.sender.getParameters();
    if (!senderParams.encodings || senderParams.encodings.length === 0) {
      senderParams.encodings = [{}];
    }
    for (const enc of senderParams.encodings) {
      enc.maxBitrate = 1_500_000;
    }
    await videoTransceiver.sender.setParameters(senderParams).catch(() => {
      api.log('warn', 'Using WebRTC default rate control');
    });

    attachVideoSeiTransform(videoTransceiver.sender, () => {
      const settings = videoTrack.getSettings();
      return { width: settings.width ?? 1280, height: settings.height ?? 720 };
    });

    // Negotiated DataChannel id=0 (matches Joyride session.mjs / mh.java)
    const channel = peer.createDataChannel('skydive', {
      negotiated: true,
      id: 0,
      ordered: true,
    });
    dc = channel;

    channel.onmessage = (event) => {
      if (typeof event.data === 'string') {
        api.sendDataChannelMessage(event.data);
      }
    };
    channel.onerror = () => {
      api.log('error', 'DataChannel error');
    };

    // 4. Offer -> ICE gathering -> POST https://chatgpt.com/realtime/sd
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await waitForIceGatheringComplete(peer, 5000);

    const localSdp = peer.localDescription?.sdp;
    if (!localSdp) throw new Error('Failed to generate SDP offer.');

    const answer = await api.sendOffer({ sdp: localSdp, ink });
    await api.startProtocol({
      sessionId: answer.sessionId,
      task,
      ink,
      sourceId,
    });

    await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    updateMuteUi();
    api.log('info', 'WebRTC answer applied', `Session: ${answer.sessionId.slice(0, 12)}…`);

    // 30-minute safety cap
    sessionTimer = window.setTimeout(() => {
      void stopSession('Maximum session duration (30m) reached');
    }, 30 * 60_000);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    api.log('error', 'Failed to start session', msg);
    await stopSession();
    setState('error');
  }
}

// Wire UI events
btnSignIn.addEventListener('click', async () => {
  setState('signing_in');
  try {
    await api.signIn(false);
    await refreshAuth();
    setState('idle');
  } catch {
    setState('idle');
  }
});

btnSwitchAccount.addEventListener('click', async () => {
  setState('signing_in');
  try {
    await api.signIn(true);
    await refreshAuth();
    setState('idle');
  } catch {
    setState('idle');
  }
});

btnSignOut.addEventListener('click', async () => {
  await stopSession('Signed out');
  await api.signOut();
  await refreshAuth();
});

btnRefreshSources.addEventListener('click', () => {
  void refreshSources();
});
modeSelect.addEventListener('change', async () => {
  currentMode = await api.setMode(modeSelect.value === 'skydive' ? 'skydive' : 'local');
  await refreshAuth();
});
sourceSelect.addEventListener('change', updatePreview);

chkSpeak.addEventListener('change', async () => {
  await api.setSpeakEnabled(chkSpeak.checked);
});
chkControl.addEventListener('change', async () => {
  const actual = await api.setControlEnabled(chkControl.checked);
  updateControlUi(actual);
});

btnStart.addEventListener('click', () => {
  void startSession();
});
btnStop.addEventListener('click', () => {
  void stopSession('Stopped by user');
});
btnMute.addEventListener('click', async () => {
  muted = !muted;
  if (currentMode === 'local' && sessionState === 'active') {
    if (muted) await api.stopVoice();
    else await api.startVoice();
  }
  updateMuteUi();
});
btnClearLog.addEventListener('click', () => {
  logList.innerHTML = '<div class="log-empty">Log cleared.</div>';
});

btnToggleHub.addEventListener('click', async () => {
  try {
    const status = hubRunning ? await api.stopHub() : await api.startHub();
    updateHubUi(status);
  } catch (err) {
    api.log('error', 'Phone Hub error', err instanceof Error ? err.message : String(err));
  }
});

btnRotateHub.addEventListener('click', async () => {
  updateHubUi(await api.rotateHubPairing());
});

btnToggleTunnel.addEventListener('click', async () => {
  btnToggleTunnel.disabled = true;
  btnToggleTunnel.textContent = tunnelRunning ? 'Stopping…' : 'Starting HTTPS…';
  try {
    const info = tunnelRunning ? await api.stopTunnel() : await api.startTunnel();
    updateHubUi(await api.getHubStatus());
    updateTunnelUi(info);
  } catch (err) {
    api.log('error', 'Tunnel error', err instanceof Error ? err.message : String(err));
  } finally {
    btnToggleTunnel.disabled = false;
  }
});

async function copyText(text: string, label: string): Promise<void> {
  if (!text || text === '—' || text === '------') return;
  try {
    await navigator.clipboard.writeText(text);
    api.log('info', `Copied ${label}`, text);
  } catch {
    api.log('warn', `Could not copy ${label}`);
  }
}

function applyBrainUi(cfg: BrainConfigInfo): void {
  chkBrainEnabled.checked = cfg.enabled;
  brainProvider.value = cfg.provider;
  brainModel.value = cfg.model;
  brainBaseUrl.value = cfg.baseUrl;
  brainApiKey.value = '';
  brainApiKey.placeholder = cfg.hasApiKey
    ? 'API key saved (encrypted) — paste to replace'
    : cfg.provider === 'ollama'
      ? 'Not needed for local Ollama'
      : 'Paste API key (stored encrypted)';
  brainBadge.textContent = cfg.enabled ? `Brain: ${cfg.provider}` : 'Brain: Off';
  brainBadge.className = cfg.enabled ? 'badge ok' : 'badge';
}

btnCopyUrl.addEventListener('click', () => void copyText(hubUrl.textContent ?? '', 'Hub URL'));
btnCopyPin.addEventListener('click', () => void copyText(hubPin.textContent ?? '', 'Pairing PIN'));
btnCopyTunnel.addEventListener('click', () =>
  void copyText('cloudflared tunnel --url http://localhost:3780', 'tunnel command'),
);

brainProvider.addEventListener('change', () => {
  const p = brainProvider.value as BrainProvider;
  const preset = BRAIN_PRESETS[p];
  if (preset) {
    brainBaseUrl.value = preset.baseUrl;
    brainModel.value = preset.model;
  }
});

btnSaveBrain.addEventListener('click', async () => {
  try {
    const saved = await api.saveBrain({
      enabled: chkBrainEnabled.checked,
      provider: brainProvider.value as BrainProvider,
      baseUrl: brainBaseUrl.value.trim(),
      model: brainModel.value.trim(),
      apiKey: brainApiKey.value.trim() || undefined,
    });
    applyBrainUi(saved);
    brainStatus.textContent = 'Saved';
  } catch (err) {
    brainStatus.textContent = err instanceof Error ? err.message : String(err);
  }
});

btnTestBrain.addEventListener('click', async () => {
  brainStatus.textContent = 'Testing…';
  try {
    await api.saveBrain({
      enabled: chkBrainEnabled.checked,
      provider: brainProvider.value as BrainProvider,
      baseUrl: brainBaseUrl.value.trim(),
      model: brainModel.value.trim(),
      apiKey: brainApiKey.value.trim() || undefined,
    });
    const res = await api.testBrain();
    brainStatus.textContent = res.ok ? `OK (${res.latencyMs ?? 0}ms)` : 'Failed — check log';
    applyBrainUi(await api.getBrain());
  } catch (err) {
    brainStatus.textContent = err instanceof Error ? err.message : String(err);
  }
});

btnClearMemory.addEventListener('click', async () => {
  await api.clearBrainMemory();
  brainStatus.textContent = 'Memory cleared';
});

btnSaveSkill.addEventListener('click', async () => {
  const trigger = skillTrigger.value.trim();
  const steps = skillSteps.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!trigger || steps.length === 0) {
    api.log('warn', 'Enter a trigger phrase and at least one step.');
    return;
  }
  try {
    await api.saveSkill({ trigger, steps });
    skillTrigger.value = '';
    skillSteps.value = '';
  } catch (err) {
    api.log('error', 'Could not save task', err instanceof Error ? err.message : String(err));
  }
});

async function submitFollowUp(): Promise<void> {
  const text = followUpInput.value.trim();
  if (!text) return;
  followUpInput.value = '';
  await api.sendFollowUp(text);
}

btnSendFollowUp.addEventListener('click', () => void submitFollowUp());
followUpInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void submitFollowUp();
});

// Wire main-process IPC events
api.onLog(appendLog);
api.onProtocolSend((raw) => {
  if (dc && dc.readyState === 'open') {
    dc.send(raw);
  }
});
api.onProtocolReady(() => {
  setState('active');
});
api.onProtocolEnd((info) => {
  if (info.isError) {
    api.log('error', info.message ?? 'Navi session ended with error');
  }
  void stopSession();
});
api.onControlChanged(updateControlUi);
api.onEmergencyStop(() => {
  void stopSession('Emergency stop');
});
api.onRemoteStart((task) => {
  if (sessionState === 'idle' || sessionState === 'error') {
    taskInput.value = task;
    void startSession();
  }
});
api.onSetMuted((nextMuted) => {
  muted = nextMuted;
  updateMuteUi();
});
api.onVoiceStatus(({ status }) => {
  if (currentMode === 'local' && sessionState === 'active') {
    headerOrb.classList.toggle('active', status === 'listening' || sessionState === 'active');
  }
});
api.onDevicesChanged(renderDevices);
api.onTunnelChanged(updateTunnelUi);
api.onSkillsChanged(renderSkills);
api.onOverlayToggleMute(() => {
  muted = !muted;
  updateMuteUi();
});

// Bootstrap
void (async () => {
  currentMode = await api.getMode();
  modeSelect.value = currentMode;
  await refreshAuth();
  await refreshSources();
  updateControlUi(await api.getControlEnabled());
  updateHubUi(await api.getHubStatus());
  updateTunnelUi(await api.getTunnelStatus());
  applyBrainUi(await api.getBrain());
  renderSkills(await api.listSkills());
  setState('idle');
})();
