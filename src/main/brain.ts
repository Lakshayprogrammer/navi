import fs from 'node:fs';
import path from 'node:path';

export type BrainProvider = 'ollama' | 'gemini' | 'groq' | 'openrouter' | 'openai' | 'custom';

export interface BrainConfig {
  enabled: boolean;
  provider: BrainProvider;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}

export interface BrainSaveRequest {
  enabled: boolean;
  provider: BrainProvider;
  baseUrl: string;
  model: string;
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

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export const PROVIDER_PRESETS: Record<BrainProvider, { label: string; baseUrl: string; defaultModel: string; needsKey: boolean }> = {
  ollama: {
    label: 'Ollama (Local / Free)',
    baseUrl: 'http://127.0.0.1:11434',
    defaultModel: 'auto',
    needsKey: false,
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.0-flash',
    needsKey: true,
  },
  groq: {
    label: 'Groq (Fast / Free tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    needsKey: true,
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    needsKey: true,
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    needsKey: true,
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    needsKey: false,
  },
};

const SYSTEM_PROMPT = `You are Navi, a concise, helpful desktop and phone work assistant.
Respond ONLY with a JSON object matching this schema:
{"reply": "<1-3 short natural sentences>", "actions": ["<optional Navi command>", ...]}

Only include items in "actions" when the user wants you to DO something on the PC.
Allowed action syntax (use exact strings):
- open <youtube|github|gmail|chatgpt|google|calendar|drive|docs|whatsapp|notepad|calc|explorer|settings|code|chrome|edge|terminal|downloads|desktop|documents|navi folder|https://...>
- play <song or video name>
- search <google query>
- note <short text>
- timer <N>m  or  timer <N>s
- scroll down  |  scroll up  |  pause  |  resume  |  next song  |  previous song
- volume up  |  volume down  |  mute audio  |  fullscreen
- new tab  |  close tab  |  next tab  |  refresh page  |  go back  |  find <text>
- copy  |  paste  |  cut  |  undo  |  redo  |  save  |  enter  |  switch window  |  show desktop
- write <text>
- screenshot

If the user is just chatting or asking a question, set "actions": [] and answer helpfully in "reply".`;

export function parseBrainResponse(raw: string): { reply: string; actions: string[] } {
  const trimmed = raw.trim();
  if (!trimmed) return { reply: '', actions: [] };

  // Strip optional markdown code fences ```json ... ```
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  // Attempt direct JSON parse, or extract first {...} block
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

export class NaviBrain {
  private config: { enabled: boolean; provider: BrainProvider; baseUrl: string; model: string };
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

    this.config = {
      enabled: Boolean(req.enabled),
      provider,
      baseUrl,
      model,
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
              ? `Could not reach Ollama at ${this.config.baseUrl}. Install Ollama and run "ollama pull llama3.2" or pick a cloud provider (Gemini/Groq/OpenAI).`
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

  async think(userMessage: string, skillTriggers: string[] = []): Promise<BrainResult | null> {
    if (!this.config.enabled) return null;

    const systemWithSkills = skillTriggers.length
      ? `${SYSTEM_PROMPT}\n- User-trained custom tasks you can also emit: ${skillTriggers.join(' | ')}`
      : SYSTEM_PROMPT;

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemWithSkills },
      ...this.history.slice(-8),
      { role: 'user', content: userMessage },
    ];

    let raw = '';
    let modelUsed = this.config.model;

    if (this.config.provider === 'ollama') {
      const result = await this.callOllama(messages);
      if (!result) return null;
      raw = result.text;
      modelUsed = result.model;
    } else {
      const result = await this.callOpenAiCompatible(messages);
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
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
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

    const res = await fetch(`${this.config.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        format: 'json',
        keep_alive: '15m',
        options: {
          num_gpu: 0,
          num_predict: 160,
          temperature: 0.3,
        },
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) {
      throw new Error(`Ollama returned HTTP ${res.status}`);
    }
    const data = (await res.json()) as { message?: { content?: string } };
    const text = data.message?.content ?? '';
    return text ? { text, model } : null;
  }

  private async callOpenAiCompatible(
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  ): Promise<{ text: string; model: string } | null> {
    const preset = PROVIDER_PRESETS[this.config.provider];
    if (preset.needsKey && !this.memoryApiKey) {
      throw new Error(`API key required for ${preset.label}. Open Navi Brain settings and paste your key.`);
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.memoryApiKey) {
      headers.Authorization = `Bearer ${this.memoryApiKey}`;
    }

    const endpoint = `${this.config.baseUrl}/chat/completions`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.config.model,
        messages,
        temperature: 0.3,
        max_tokens: 350,
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      let detail = '';
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        detail = body.error?.message ? `: ${body.error.message.slice(0, 120)}` : '';
      } catch {
        // ignore parse error
      }
      throw new Error(`${preset.label} HTTP ${res.status}${detail}`);
    }

    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    return text ? { text, model: data.model ?? this.config.model } : null;
  }
}
