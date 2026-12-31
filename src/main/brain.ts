import fs from 'node:fs';
import path from 'node:path';

export type BrainProvider = 'nvidia' | 'omniroute' | 'ollama' | 'gemini' | 'groq' | 'openrouter' | 'openai' | 'custom';

export interface BrainConfig {
  enabled: boolean;
  provider: BrainProvider;
  baseUrl: string;
  model: string;
  visionEnabled: boolean;
  hasApiKey: boolean;
}

export interface BrainSaveRequest {
  enabled: boolean;
  provider: BrainProvider;
  baseUrl: string;
  model: string;
  visionEnabled?: boolean;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface BrainResult {
  reply: string;
  actions: string[];
  modelUsed: string;
}

export interface BrainSecretStore {
  encrypt: (plain: string) => Buffer;
  decrypt: (data: Buffer) => string;
  isAvailable: () => boolean;
}

export interface BrainThinkOptions {
  skillTriggers?: string[];
  imageDataUrl?: string | null;
  guideOnly?: boolean;
}

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export const PROVIDER_PRESETS: Record<
  BrainProvider,
  { label: string; baseUrl: string; defaultModel: string; needsKey: boolean; supportsVision: boolean }
> = {
  nvidia: {
    label: 'NVIDIA NIM (Online · Nemotron VL)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    needsKey: true,
    supportsVision: true,
  },
  omniroute: {
    label: 'OmniRoute (Local Gateway · Multi-Provider)',
    baseUrl: 'http://127.0.0.1:20128/v1',
    defaultModel: 'auto',
    needsKey: false,
    supportsVision: true,
  },
  ollama: {
    label: 'Ollama (Local / 100% Free)',
    baseUrl: 'http://127.0.0.1:11434',
    defaultModel: 'auto',
    needsKey: false,
    supportsVision: true,
  },
  gemini: {
    label: 'Google Gemini 2.5 Flash (Free tier + Vision)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    needsKey: true,
    supportsVision: true,
  },
  openrouter: {
    label: 'OpenRouter Free Router (No card)',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/free',
    needsKey: true,
    supportsVision: true,
  },
  groq: {
    label: 'Groq Llama 3.3 70B (Fast free tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    needsKey: true,
    supportsVision: false,
  },
  openai: {
    label: 'OpenAI GPT-4o Mini',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    needsKey: true,
    supportsVision: true,
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    needsKey: false,
    supportsVision: true,
  },
};

const SYSTEM_PROMPT = `You are Navi, a modern real-time desktop and phone assistant inspired by OpenAI Skydive.
You can see the user's screen (when attached), draw live glowing annotations on it, speak concise answers, and run safe desktop actions.
Respond ONLY with a JSON object matching this exact schema:
{"reply": "<1-3 short natural spoken sentences>", "actions": ["<optional command>", ...]}

Allowed action commands (use exact syntax):
- Visual screen annotations (coordinates 0-1000 normalized to screen width/height!):
  - circle <x>,<y>,<r> <optional label>
  - highlight <x>,<y>,<w>,<h> <optional label>
  - arrow <x1>,<y1>,<x2>,<y2> <optional label>
  - clear annotations
- Desktop/web actions:
  - open <youtube|github|gmail|chatgpt|google|calendar|drive|docs|whatsapp|notepad|calc|explorer|settings|code|chrome|edge|terminal|downloads|desktop|documents|navi folder|https://...>
  - play <song or video name>
  - search <google query>
  - note <short text>
  - timer <N>m  or  timer <N>s
  - scroll down | scroll up | pause | resume | next song | previous song | volume up | volume down | mute audio | fullscreen
  - new tab | close tab | next tab | refresh page | go back | find <text>
  - copy | paste | cut | undo | redo | save | enter | switch window | show desktop | minimize | maximize | close window
  - write <text>
  - screenshot

If the user asks a question or wants guidance, answer concisely in "reply" and optionally add circle/highlight/arrow annotations when a screen image is provided.
If the user just chats, return "actions": [].`;

export function parseBrainResponse(raw: string): { reply: string; actions: string[] } {
  const trimmed = raw.trim();
  if (!trimmed) return { reply: '', actions: [] };

  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  const jsonStart = candidate.indexOf('{');
  const jsonEnd = candidate.lastIndexOf('}');
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(candidate.slice(jsonStart, jsonEnd + 1)) as {
        reply?: unknown;
        actions?: unknown;
      };
      if (typeof parsed.reply === 'string') {
        const actions = Array.isArray(parsed.actions)
          ? parsed.actions
              .filter((a): a is string => typeof a === 'string')
              .map((a) => a.trim())
              .filter(Boolean)
              .slice(0, 6)
          : [];
        return { reply: parsed.reply.trim(), actions };
      }
    } catch {
      // Fallback to plain text
    }
  }

  return { reply: candidate.slice(0, 600), actions: [] };
}

type OutMessage =
  | { role: 'system' | 'assistant'; content: string }
  | {
      role: 'user';
      content:
        | string
        | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
    };

export class NaviBrain {
  private config: {
    enabled: boolean;
    provider: BrainProvider;
    baseUrl: string;
    model: string;
    visionEnabled: boolean;
  };
  private readonly configPath: string;
  private readonly secretPath: string;
  private history: ChatTurn[] = [];
  private memoryApiKey = '';

  constructor(
    userDataDir: string,
    private readonly secretStore?: BrainSecretStore,
  ) {
    this.configPath = path.join(userDataDir, 'navi-brain.json');
    this.secretPath = path.join(userDataDir, 'navi-brain.bin');
    this.config = {
      enabled: true,
      provider: 'ollama',
      baseUrl: PROVIDER_PRESETS.ollama.baseUrl,
      model: PROVIDER_PRESETS.ollama.defaultModel,
      visionEnabled: false,
    };
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<BrainConfig>;
        const provider: BrainProvider =
          parsed.provider && parsed.provider in PROVIDER_PRESETS ? parsed.provider : 'ollama';
        this.config = {
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
          provider,
          baseUrl:
            typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
              ? parsed.baseUrl.trim().replace(/\/+$/, '')
              : PROVIDER_PRESETS[provider].baseUrl,
          model:
            typeof parsed.model === 'string' && parsed.model.trim()
              ? parsed.model.trim()
              : PROVIDER_PRESETS[provider].defaultModel,
          visionEnabled: typeof parsed.visionEnabled === 'boolean' ? parsed.visionEnabled : false,
        };
      }
    } catch {
      // keep defaults
    }
    this.memoryApiKey = this.readApiKey();
  }

  private readApiKey(): string {
    try {
      if (!fs.existsSync(this.secretPath) || !this.secretStore?.isAvailable()) return '';
      return this.secretStore.decrypt(fs.readFileSync(this.secretPath)).trim();
    } catch {
      return '';
    }
  }

  private writeApiKey(key: string): void {
    this.memoryApiKey = key.trim();
    if (!this.memoryApiKey) {
      if (fs.existsSync(this.secretPath)) fs.rmSync(this.secretPath, { force: true });
      return;
    }
    if (!this.secretStore?.isAvailable()) {
      throw new Error('OS credential encryption (DPAPI) is unavailable; refusing to store API key in plaintext.');
    }
    fs.mkdirSync(path.dirname(this.secretPath), { recursive: true });
    fs.writeFileSync(this.secretPath, this.secretStore.encrypt(this.memoryApiKey));
  }

  getConfig(): BrainConfig {
    return {
      ...this.config,
      hasApiKey: Boolean(this.memoryApiKey),
    };
  }

  saveConfig(req: BrainSaveRequest): BrainConfig {
    const provider: BrainProvider = req.provider in PROVIDER_PRESETS ? req.provider : 'ollama';
    const preset = PROVIDER_PRESETS[provider];
    const baseUrl = (req.baseUrl?.trim() || preset.baseUrl).replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new Error('Base URL must start with http:// or https://');
    }
    const model = req.model?.trim() || preset.defaultModel;
    const visionEnabled =
      typeof req.visionEnabled === 'boolean' ? req.visionEnabled : this.config.visionEnabled;

    this.config = {
      enabled: Boolean(req.enabled),
      provider,
      baseUrl,
      model,
      visionEnabled,
    };

    if (req.clearApiKey) {
      this.writeApiKey('');
    } else if (typeof req.apiKey === 'string' && req.apiKey.trim()) {
      this.writeApiKey(req.apiKey.trim());
    }

    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
    return this.getConfig();
  }

  clearMemory(): void {
    this.history = [];
  }

  async testConnection(): Promise<{ ok: boolean; message: string; model?: string; latencyMs?: number }> {
    const started = Date.now();
    try {
      const res = await this.think('Reply with {"reply":"Brain connected!","actions":[]}');
      if (!res) {
        return {
          ok: false,
          message:
            this.config.provider === 'ollama'
              ? `Could not reach Ollama at ${this.config.baseUrl}. Install Ollama and pull a model (e.g. qwen2.5:1.5b or vision model qwen3.5:4b).`
              : 'Brain returned an empty response. Check Base URL, model, and API key.',
        };
      }
      return {
        ok: true,
        model: res.modelUsed,
        latencyMs: Date.now() - started,
        message: `Connected to ${res.modelUsed} in ${Date.now() - started} ms`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async think(
    userMessage: string,
    optionsOrTriggers: string[] | BrainThinkOptions = [],
  ): Promise<BrainResult | null> {
    if (!this.config.enabled) return null;

    const opts: BrainThinkOptions = Array.isArray(optionsOrTriggers)
      ? { skillTriggers: optionsOrTriggers }
      : optionsOrTriggers;

    const parts = [SYSTEM_PROMPT];
    if (opts.skillTriggers?.length) {
      parts.push(`- User-trained custom tasks you can also emit: ${opts.skillTriggers.join(' | ')}`);
    }
    if (opts.guideOnly) {
      parts.push(
        '- GUIDE MODE ACTIVE: Do NOT emit clicking/typing/window-closing actions. Use circle/highlight/arrow annotations and concise spoken guidance only.',
      );
    }

    const useImage = Boolean(opts.imageDataUrl && this.config.visionEnabled);

    const baseMessages: OutMessage[] = [
      { role: 'system', content: parts.join('\n') },
      ...this.history.slice(-8),
    ];

    let raw = '';
    let modelUsed = this.config.model;

    if (this.config.provider === 'ollama') {
      const result = await this.callOllama(baseMessages, userMessage, useImage ? opts.imageDataUrl! : null);
      if (!result) return null;
      raw = result.text;
      modelUsed = result.model;
    } else {
      const userContent = useImage
        ? [
            { type: 'text' as const, text: userMessage },
            { type: 'image_url' as const, image_url: { url: opts.imageDataUrl! } },
          ]
        : userMessage;
      const result = await this.callOpenAiCompatible([
        ...baseMessages,
        { role: 'user', content: userContent },
      ]);
      if (!result) return null;
      raw = result.text;
      modelUsed = result.model;
    }

    const parsed = parseBrainResponse(raw);
    if (!parsed.reply && parsed.actions.length === 0) return null;

    this.history.push({ role: 'user', content: userMessage });
    this.history.push({ role: 'assistant', content: parsed.reply || parsed.actions.join('; ') });
    if (this.history.length > 16) {
      this.history = this.history.slice(-16);
    }

    return { reply: parsed.reply, actions: parsed.actions, modelUsed };
  }

  private async callOllama(
    baseMessages: OutMessage[],
    userMessage: string,
    imageDataUrl: string | null,
  ): Promise<{ text: string; model: string } | null> {
    let model = this.config.model;
    if (!model || model === 'auto') {
      try {
        const tagsRes = await fetch(`${this.config.baseUrl}/api/tags`, {
          signal: AbortSignal.timeout(2500),
        });
        if (!tagsRes.ok) return null;
        const tags = (await tagsRes.json()) as { models?: Array<{ name?: string }> };
        model = tags.models?.[0]?.name ?? '';
      } catch {
        return null;
      }
      if (!model) return null;
    }

    const ollamaUser: { role: 'user'; content: string; images?: string[] } = {
      role: 'user',
      content: userMessage,
    };
    if (imageDataUrl) {
      const comma = imageDataUrl.indexOf(',');
      ollamaUser.images = [comma >= 0 ? imageDataUrl.slice(comma + 1) : imageDataUrl];
    }

    const res = await fetch(`${this.config.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [...baseMessages, ollamaUser],
        stream: false,
        format: 'json',
        keep_alive: '15m',
        options: {
          num_gpu: 0,
          num_predict: 180,
          temperature: 0.3,
        },
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) {
      // Automatic fallback: if a text-only Ollama model (like qwen2.5:1.5b) rejects image input, retry without image!
      if (res.status === 400 && imageDataUrl) {
        return this.callOllama(baseMessages, userMessage, null);
      }
      throw new Error(`Ollama returned HTTP ${res.status}`);
    }
    const data = (await res.json()) as { message?: { content?: string } };
    const text = data.message?.content ?? '';
    return text ? { text, model } : null;
  }

  private async callOpenAiCompatible(
    messages: OutMessage[],
    allowImageFallback = true,
  ): Promise<{ text: string; model: string } | null> {
    const preset = PROVIDER_PRESETS[this.config.provider];
    if (preset.needsKey && !this.memoryApiKey) {
      throw new Error(`API key required for ${preset.label}. Open Brain settings and paste your key.`);
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.memoryApiKey) {
      headers.Authorization = `Bearer ${this.memoryApiKey}`;
    }

    const hasImage = messages.some(
      (m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'image_url'),
    );

    const endpoint = `${this.config.baseUrl}/chat/completions`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.config.model,
        messages,
        stream: false,
        temperature: 0.3,
        max_tokens: 800,
      }),
      signal: AbortSignal.timeout(35_000),
    });

    if (!res.ok) {
      // Automatic fallback: if image input fails (400/422 unsupported or transient 503 vision screener error), retry as text-only!
      if (allowImageFallback && hasImage && (res.status === 400 || res.status === 422 || res.status === 503)) {
        const stripped: OutMessage[] = messages.map((m) => {
          if (m.role !== 'user' || !Array.isArray(m.content)) return m;
          const textOnly = m.content
            .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
            .map((part) => part.text)
            .join('\n');
          return { role: 'user', content: textOnly };
        });
        return this.callOpenAiCompatible(stripped, false);
      }
      let detail = '';
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        detail = body.error?.message ? `: ${body.error.message.slice(0, 140)}` : '';
      } catch {
        // ignore parse error
      }
      throw new Error(`${preset.label} HTTP ${res.status}${detail}`);
    }

    const rawBody = await res.text();
    let data: {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    try {
      data = JSON.parse(rawBody) as typeof data;
    } catch {
      if (this.config.provider === 'omniroute' && rawBody.includes('data: [DONE]')) {
        throw new Error(
          'OmniRoute returned an empty stream. Connect a free provider (Gemini/OpenRouter/Groq) in http://localhost:20128 or switch Navi to Ollama.',
        );
      }
      throw new Error(`${preset.label} returned non-JSON response.`);
    }
    const text = data.choices?.[0]?.message?.content ?? '';
    return text ? { text, model: data.model ?? this.config.model } : null;
  }
}
