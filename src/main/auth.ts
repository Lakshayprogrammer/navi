import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { app, safeStorage, shell } from 'electron';
import type { AuthStatus } from './types';

// Exact constants ported from Joyride l1.java and e1.java
const OAUTH_BASE = 'https://auth.openai.com';
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = '/auth/callback';
const REDIRECT_URI = `http://${CALLBACK_HOST}:${CALLBACK_PORT}${CALLBACK_PATH}`;
const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SIGN_IN_TIMEOUT_MS = 170_000;

interface StoredSession {
  access_token: string;
  account_id: string | null;
  refresh_token: string | null;
  expires: number;
}

export interface AuthToken {
  accessToken: string;
  accountId: string | null;
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly cancelled = false,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export function extractChatGptAccountId(jwt: string): string | null {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const authClaim = payload?.['https://api.openai.com/auth'];
    const id = authClaim?.chatgpt_account_id;
    if (typeof id === 'string' && ACCOUNT_ID_RE.test(id)) return id;
  } catch {
    // Malformed JWT payload
  }
  return null;
}

export class AuthManager {
  private readonly storePath: string;
  private activeServer: http.Server | null = null;
  private activeCancel: (() => void) | null = null;

  constructor(userDataDir?: string) {
    const baseDir = userDataDir ?? app.getPath('userData');
    this.storePath = path.join(baseDir, 'account.bin');
  }

  private readStoredSession(): StoredSession | null {
    if (!fs.existsSync(this.storePath)) return null;
    if (!safeStorage.isEncryptionAvailable()) {
      throw new AuthError('OS credential encryption (DPAPI) is unavailable.');
    }
    const encrypted = fs.readFileSync(this.storePath);
    const json = safeStorage.decryptString(encrypted);
    const parsed = JSON.parse(json) as Partial<StoredSession>;
    if (typeof parsed.access_token !== 'string' || !parsed.access_token) return null;
    return {
      access_token: parsed.access_token,
      account_id: typeof parsed.account_id === 'string' ? parsed.account_id : null,
      refresh_token: typeof parsed.refresh_token === 'string' ? parsed.refresh_token : null,
      expires: typeof parsed.expires === 'number' ? parsed.expires : 0,
    };
  }

  private writeStoredSession(session: StoredSession): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new AuthError('OS credential encryption (DPAPI) is unavailable; refusing to store tokens in plaintext.');
    }
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const encrypted = safeStorage.encryptString(JSON.stringify(session));
    const tmpPath = `${this.storePath}.tmp`;
    fs.writeFileSync(tmpPath, encrypted);
    fs.renameSync(tmpPath, this.storePath);
  }

  getStatus(): AuthStatus {
    try {
      const session = this.readStoredSession();
      if (!session) {
        return { signedIn: false, accountId: null, expiresAt: null };
      }
      return {
        signedIn: true,
        accountId: session.account_id,
        expiresAt: session.expires || null,
      };
    } catch {
      return { signedIn: false, accountId: null, expiresAt: null };
    }
  }

  signOut(): void {
    this.cancelSignIn();
    if (fs.existsSync(this.storePath)) {
      fs.rmSync(this.storePath, { force: true });
    }
  }

  cancelSignIn(): void {
    const cancel = this.activeCancel;
    this.activeCancel = null;
    cancel?.();
    if (this.activeServer) {
      try {
        this.activeServer.close();
      } catch {
        // ignore
      }
      this.activeServer = null;
    }
  }

  async signIn(switchAccount = false): Promise<AuthStatus> {
    this.cancelSignIn();

    const state = crypto.randomBytes(32).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const authUrl = new URL(`${OAUTH_BASE}/oauth/authorize`);
    if (switchAccount) {
      authUrl.searchParams.set('prompt', 'select_account');
      try {
        const current = this.readStoredSession();
        if (current?.account_id) {
          authUrl.searchParams.set('current_workspace_id', current.account_id);
        }
      } catch {
        // ignore unreadable previous session
      }
    }

    const params: Record<string, string> = {
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: 'openid profile email offline_access',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      id_token_add_organizations: 'true',
      codex_cli_simplified_flow: 'true',
      originator: 'skydroid',
    };
    for (const [k, v] of Object.entries(params)) {
      authUrl.searchParams.set(k, v);
    }

    const code = await this.waitForCallback(authUrl.toString(), state);
    const token = await this.exchangeToken(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: codeVerifier,
      },
      null,
    );
    return {
      signedIn: true,
      accountId: token.accountId,
      expiresAt: this.readStoredSession()?.expires ?? null,
    };
  }

  async getValidToken(forceRefresh = false): Promise<AuthToken> {
    const session = this.readStoredSession();
    if (!session) {
      throw new AuthError('Sign-in required.');
    }
    const expiresSoon = session.expires <= Date.now() + 60_000;
    if (!forceRefresh && !expiresSoon) {
      return { accessToken: session.access_token, accountId: session.account_id };
    }
    if (!session.refresh_token) {
      throw new AuthError('Session expired and no refresh token is available. Please sign in again.');
    }
    return this.exchangeToken(
      {
        grant_type: 'refresh_token',
        refresh_token: session.refresh_token,
      },
      session,
    );
  }

  private async exchangeToken(
    fields: Record<string, string>,
    previous: StoredSession | null,
  ): Promise<AuthToken> {
    const body = new URLSearchParams({ ...fields, client_id: CLIENT_ID }).toString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(`${OAUTH_BASE}/oauth/token`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: controller.signal,
      });
      if (res.status !== 200) {
        throw new AuthError(`Token endpoint returned HTTP ${res.status}`, res.status);
      }
      const data = (await res.json()) as {
        access_token?: string;
        id_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
      if (typeof data.access_token !== 'string' || !data.access_token) {
        throw new AuthError('Token response did not contain access_token.');
      }
      const accountId =
        extractChatGptAccountId(data.access_token) ??
        (typeof data.id_token === 'string' ? extractChatGptAccountId(data.id_token) : null) ??
        previous?.account_id ??
        null;

      const refreshToken =
        typeof data.refresh_token === 'string' && data.refresh_token.length > 0
          ? data.refresh_token
          : (fields.refresh_token ?? previous?.refresh_token ?? null);

      const expiresInSec = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600;
      const stored: StoredSession = {
        access_token: data.access_token,
        account_id: accountId,
        refresh_token: refreshToken,
        expires: Date.now() + expiresInSec * 1000,
      };
      this.writeStoredSession(stored);
      return { accessToken: stored.access_token, accountId: stored.account_id };
    } finally {
      clearTimeout(timer);
    }
  }

  private waitForCallback(authorizeUrl: string, expectedState: string): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.activeCancel = null;
        if (this.activeServer) {
          try {
            this.activeServer.close();
          } catch {
            // ignore
          }
          this.activeServer = null;
        }
        fn();
      };

      const server = http.createServer((req, res) => {
        if (!req.url || !req.url.startsWith(`${CALLBACK_PATH}?`)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        const parsed = new URL(req.url, `http://${CALLBACK_HOST}:${CALLBACK_PORT}`);
        const state = parsed.searchParams.get('state');
        if (state !== expectedState) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('State mismatch.');
          return;
        }
        const code = parsed.searchParams.get('code');
        const error = parsed.searchParams.get('error');
        const ok = Boolean(code && code.trim() && !error);
        const message = ok
          ? 'Sign-in complete! Return to Navi. You can close this tab.'
          : 'Sign-in was cancelled or failed. Return to Navi to try again.';

        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          Connection: 'close',
        });
        res.end(message);

        if (ok && code) {
          finish(() => resolve(code));
        } else {
          finish(() => reject(new AuthError('Sign-in was cancelled.', undefined, true)));
        }
      });

      const timeout = setTimeout(() => {
        finish(() => reject(new AuthError('Sign-in timed out after 170 seconds.')));
      }, SIGN_IN_TIMEOUT_MS);

      this.activeCancel = () => {
        finish(() => reject(new AuthError('Sign-in cancelled.', undefined, true)));
      };

      server.on('error', (err) => {
        finish(() =>
          reject(new AuthError(`Could not bind loopback callback on port ${CALLBACK_PORT}: ${err.message}`)),
        );
      });

      this.activeServer = server;
      server.listen(CALLBACK_PORT, CALLBACK_HOST, () => {
        shell.openExternal(authorizeUrl).catch((err) => {
          finish(() => reject(new AuthError(`Could not open browser for sign-in: ${String(err)}`)));
        });
      });
    });
  }
}
