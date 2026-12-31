import { randomUUID } from 'node:crypto';
import { openSkydive } from './android.mjs';
import { typedSession } from './session.mjs';

/**
 * Node.js/Electron desktop bridge replacing Joyride's QuickJS peer.mjs.
 * Reuses commands.mjs, android.mjs, session.mjs, and timing.json unmodified.
 */
export class SkydiveProtocolHost {
  #callbacks;
  #stream = null;
  #session = null;
  #picture = null;
  #closed = false;

  constructor(callbacks) {
    this.#callbacks = callbacks;
  }

  #finish = (error) => {
    if (this.#closed) return;
    this.#closed = true;
    const isError = Boolean(error);
    const isAccessDenied = error?.code === 'SKYDIVE_ACCESS';
    const isUsageLimit = error?.code === 'SKYDIVE_LIMIT';
    const message = error instanceof Error ? error.message : error ? String(error) : undefined;
    this.#callbacks.onEnd({ isError, isAccessDenied, isUsageLimit, message });
  };

  #call = async (_kind, { method, params }) => {
    if (method === 'skydive_frame') return this.#picture;
    if (method === 'skydive_key_frame' || method === 'skydive_stop') return true;
    if (method === 'skydive_open') {
      return {
        app: 'desktop',
        stream_id: randomUUID(),
        cursor: true,
        foreground: true,
        live_voice: this.#callbacks.voice,
        ink: this.#callbacks.ink,
      };
    }
    return this.#callbacks.onDispatch(method, params ?? {});
  };

  async start({ sessionId, task = '', ink = true }) {
    if (this.#closed) return;
    const voice = task === '';
    this.#callbacks.voice = voice;
    this.#callbacks.ink = Boolean(ink);

    this.#stream = await openSkydive(
      'desktop',
      this.#call,
      undefined,
      { sessionId: randomUUID() },
      this.#finish,
    );

    this.#session = typedSession({
      voice,
      instruction: voice ? undefined : task,
      send: (event) => this.#callbacks.onSend(JSON.stringify(event)),
      ready: () => this.#callbacks.onReady(),
      close: this.#finish,
      redirect: this.#stream.redirect,
      linkChanged: () => this.#stream?.redirect({ forgetPictures: true }),
      commands: this.#stream.receive,
      onLabel: this.#stream.announce,
    });

    this.#session.answer({
      session: { id: sessionId },
      transport: { type: 'webrtc', sdp: 'native' },
    });
  }

  async onFrame(frameMeta) {
    if (this.#closed || !this.#stream) return;
    this.#picture = { ...frameMeta, mimeType: 'video/avc', data: true };
    try {
      await this.#stream.next({ video: true });
    } catch (error) {
      this.#finish(error);
    }
  }

  async onDataChannelMessage(rawJson) {
    if (this.#closed || !this.#session) return;
    try {
      await this.#session.receive(rawJson);
    } catch (error) {
      this.#finish(error);
    }
  }

  async append(text) {
    if (this.#closed || !this.#session) {
      throw new Error('No active Navi session');
    }
    return this.#session.append(text);
  }

  interrupt() {
    if (this.#closed || !this.#stream) return;
    try {
      this.#stream.redirect({ forgetPictures: true });
    } catch {
      // ignore if already stopped
    }
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#session?.disconnect();
    } catch {
      // ignore
    }
    try {
      void this.#stream?.stop();
    } catch {
      // ignore
    }
  }
}
