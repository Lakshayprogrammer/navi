import type { AuthToken } from './auth';
import type { SignalingAnswer, SignalingOfferRequest } from './types';

// Exact endpoint & error classifier ported from Joyride sh.java and rh.java
export const SIGNALING_URL = 'https://chatgpt.com/realtime/sd';
const MAX_ANSWER_BYTES = 131_072;
const SIGNALING_TIMEOUT_MS = 15_000;

export class SignalingError extends Error {
  constructor(
    public readonly status: number,
    public readonly category: string,
    public readonly isAccessDenied: boolean,
    public readonly isUsageLimit: boolean,
  ) {
    super(
      isUsageLimit
        ? 'Skydive usage limit reached'
        : `Skydive HTTP ${status}${category ? ` (${category})` : ''}`,
    );
    this.name = 'SignalingError';
  }
}

const KNOWN_ERROR_FIELDS = [
  'keyboard',
  'command_extensions',
  'timing',
  'reasoning_effort',
  'drawing',
  'previews',
  'model',
  'audio',
  'video',
  'transport',
  'computer',
  'input',
  'session',
];

export function classifySignalingError(status: number, rawBody: string): string {
  if (status === 401 || status === 403) return 'access';
  if (status !== 400 && status !== 429) return '';
  if (!rawBody) return status === 400 ? 'empty' : '';

  try {
    const parsed = JSON.parse(rawBody);
    const errObj = parsed && typeof parsed === 'object' && 'error' in parsed ? parsed.error : parsed;
    const code = errObj?.code;
    const type = errObj?.type;
    if (
      code === 'rate_limit_exceeded' ||
      code === 'usage_limit_reached' ||
      type === 'rate_limit_exceeded' ||
      type === 'usage_limit_reached'
    ) {
      return 'usage_limit';
    }
  } catch {
    // non-JSON error response
  }

  if (status === 429) return '';

  const lower = rawBody.toLowerCase();
  if (!lower.trim()) return 'empty';
  if (lower.includes('<html')) return 'html';
  if (lower.includes('platform') && !lower.includes('macos') && !lower.includes('android')) {
    return 'platform';
  }

  const normalized = lower.replace(/[_-]/g, ' ');
  const entitlementTerms = [
    'entitlement',
    'access denied',
    'no access',
    'not have access',
    "n't have access",
    'n’t have access',
    'skydive access required',
    'forbidden',
    'not entitled',
    'permission denied',
    'skydive not enabled',
    'skydive is not enabled',
  ];
  if (entitlementTerms.some((t) => normalized.includes(t))) return 'entitlement';

  const accessTerms = [
    'permission',
    'access',
    'unauthorized',
    'not allowed',
    'unsupported client',
    'entitlement',
    'forbidden',
    'not enabled',
    'authorization',
  ];
  if (accessTerms.some((t) => lower.includes(t))) return 'access';

  if (lower.includes('sdp') || lower.includes('webrtc')) return 'transport';

  for (const field of KNOWN_ERROR_FIELDS) {
    if (lower.includes(field)) return field;
  }

  if (lower.includes('missing') || lower.includes('required') || lower.includes('validation')) {
    return 'schema';
  }

  return lower.trimStart().startsWith('{') ? 'json' : 'other';
}

export function buildOfferBody(sdp: string, ink: boolean): Record<string, unknown> {
  const drawingSupported = ink ? ['ink', 'annotations.clear'] : [];
  return {
    session: {
      type: 'skydive',
      computer: {
        platform: 'macos',
        reasoning_effort: 'low',
        command_extensions: ['hangup'],
        timing: {
          sleep_mode: 'relative',
          client_monotonic: true,
          client_action_freshness: true,
        },
        keyboard: { keys: [], symbolic_hotkeys: [] },
        drawing: { supported: drawingSupported },
        previews: [],
      },
      input: [],
    },
    transport: {
      type: 'webrtc',
      dcid: 0,
      sdp,
    },
  };
}

export function parseSignalingAnswer(json: unknown): SignalingAnswer {
  if (!json || typeof json !== 'object') {
    throw new Error('Invalid Skydive answer');
  }
  const obj = json as { session?: { id?: unknown }; transport?: { type?: unknown; dcid?: unknown; sdp?: unknown } };
  const sessionId = obj.session?.id;
  const transport = obj.transport;

  if (
    transport?.type !== 'webrtc' ||
    (transport.dcid !== undefined && transport.dcid !== 0) ||
    typeof sessionId !== 'string' ||
    !sessionId.trim() ||
    sessionId.length > 256 ||
    typeof transport.sdp !== 'string' ||
    !transport.sdp.startsWith('v=0')
  ) {
    throw new Error('Invalid Skydive answer');
  }

  return { sessionId, sdp: transport.sdp };
}

export async function postSkydiveOffer(
  request: SignalingOfferRequest,
  token: AuthToken,
  timeoutMs = SIGNALING_TIMEOUT_MS,
): Promise<SignalingAnswer> {
  if (!token.accessToken.trim()) {
    throw new Error('Sign-in required');
  }

  const headers: Record<string, string> = {
    'User-Agent': 'Joyride-Android/1',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token.accessToken}`,
  };
  if (token.accountId) {
    headers['ChatGPT-Account-Id'] = token.accountId;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(SIGNALING_URL, {
      method: 'POST',
      redirect: 'manual',
      headers,
      body: JSON.stringify(buildOfferBody(request.sdp, request.ink)),
      signal: controller.signal,
    });

    if (res.status < 200 || res.status >= 300) {
      let body = '';
      if (res.status === 400 || res.status === 429) {
        try {
          body = (await res.text()).slice(0, 8192);
        } catch {
          body = '';
        }
      }
      const category = classifySignalingError(res.status, body);
      const isUsageLimit = category === 'usage_limit';
      const isAccessDenied =
        res.status === 403 || (res.status === 400 && category === 'entitlement');
      throw new SignalingError(res.status, category, isAccessDenied, isUsageLimit);
    }

    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_ANSWER_BYTES) {
      throw new Error('Oversized Skydive answer');
    }
    return parseSignalingAnswer(JSON.parse(text));
  } finally {
    clearTimeout(timer);
  }
}
