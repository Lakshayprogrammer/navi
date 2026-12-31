import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Display } from 'electron';
import type { CursorPayload, InkPayload, LogLevel } from './types';

export interface AdapterCallbacks {
  onLog: (level: LogLevel, title: string, detail?: string) => void;
  onInk: (payload: InkPayload, frameWidth: number, frameHeight: number) => void;
  onLabel: (text: string) => void;
  onCursor: (payload: CursorPayload) => void;
}

const WIN_INPUT_BOOTSTRAP = String.raw`
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class DotsWinInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern short VkKeyScanW(char ch);

  public const uint INPUT_KEYBOARD = 1;
  public const uint KEYEVENTF_KEYUP = 0x0002;
  public const uint KEYEVENTF_UNICODE = 0x0004;

  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  public const uint MOUSEEVENTF_WHEEL = 0x0800;
  public const uint MOUSEEVENTF_HWHEEL = 0x1000;

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion U;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public MOUSEINPUT mi;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  public static void SendText(string text) {
    foreach (char c in text) {
      INPUT[] inputs = new INPUT[2];
      inputs[0].type = INPUT_KEYBOARD;
      inputs[0].U.ki.wScan = c;
      inputs[0].U.ki.dwFlags = KEYEVENTF_UNICODE;
      inputs[1].type = INPUT_KEYBOARD;
      inputs[1].U.ki.wScan = c;
      inputs[1].U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
      SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
  }

  public static void SendVk(ushort vk, bool up) {
    INPUT[] inputs = new INPUT[1];
    inputs[0].type = INPUT_KEYBOARD;
    inputs[0].U.ki.wVk = vk;
    inputs[0].U.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0;
    SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void ReleaseAll() {
    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, UIntPtr.Zero);
    ushort[] mods = { 0x10, 0x11, 0x12, 0x5B };
    foreach (ushort vk in mods) SendVk(vk, true);
  }
}
"@
[Console]::Out.WriteLine("READY")
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $cmd = $line | ConvertFrom-Json
    switch ($cmd.op) {
      "move" { [DotsWinInput]::SetCursorPos([int]$cmd.x, [int]$cmd.y) | Out-Null }
      "click" {
        [DotsWinInput]::SetCursorPos([int]$cmd.x, [int]$cmd.y) | Out-Null
        if ($cmd.button -eq "right") {
          [DotsWinInput]::mouse_event([DotsWinInput]::MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, [UIntPtr]::Zero)
          [DotsWinInput]::mouse_event([DotsWinInput]::MOUSEEVENTF_RIGHTUP, 0, 0, 0, [UIntPtr]::Zero)
        } else {
          [DotsWinInput]::mouse_event([DotsWinInput]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
          [DotsWinInput]::mouse_event([DotsWinInput]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
        }
      }
      "down" {
        [DotsWinInput]::SetCursorPos([int]$cmd.x, [int]$cmd.y) | Out-Null
        [DotsWinInput]::mouse_event([DotsWinInput]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
      }
      "up" {
        [DotsWinInput]::SetCursorPos([int]$cmd.x, [int]$cmd.y) | Out-Null
        [DotsWinInput]::mouse_event([DotsWinInput]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
      }
      "wheel" {
        if ($cmd.x -ge 0 -and $cmd.y -ge 0) {
          [DotsWinInput]::SetCursorPos([int]$cmd.x, [int]$cmd.y) | Out-Null
        }
        if ($cmd.dy -ne 0) { [DotsWinInput]::mouse_event([DotsWinInput]::MOUSEEVENTF_WHEEL, 0, 0, [int]$cmd.dy, [UIntPtr]::Zero) }
        if ($cmd.dx -ne 0) { [DotsWinInput]::mouse_event([DotsWinInput]::MOUSEEVENTF_HWHEEL, 0, 0, [int]$cmd.dx, [UIntPtr]::Zero) }
      }
      "text" { [DotsWinInput]::SendText([string]$cmd.text) }
      "chord" {
        foreach ($vk in $cmd.mods) { [DotsWinInput]::SendVk([uint16]$vk, $false) }
        [DotsWinInput]::SendVk([uint16]$cmd.key, $false)
        [DotsWinInput]::SendVk([uint16]$cmd.key, $true)
        $rev = @($cmd.mods); [Array]::Reverse($rev)
        foreach ($vk in $rev) { [DotsWinInput]::SendVk([uint16]$vk, $true) }
      }
      "release" { [DotsWinInput]::ReleaseAll() }
    }
    [Console]::Out.WriteLine("OK")
  } catch {
    [Console]::Out.WriteLine("ERR:" + $_.Exception.Message)
  }
}
`;

const VK_MAP: Record<string, number> = {
  ctrl: 0x11,
  control: 0x11,
  shift: 0x10,
  alt: 0x12,
  option: 0x12,
  meta: 0x5b,
  cmd: 0x5b,
  command: 0x5b,
  win: 0x5b,
  super: 0x5b,
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  esc: 0x1b,
  escape: 0x1b,
  space: 0x20,
  pageup: 0x21,
  pagedown: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  delete: 0x2e,
  spotlight: 0x5b,
  back: 0xa6,
  browserback: 0xa6,
  browser_back: 0xa6,
  forward: 0xa7,
  volume_mute: 0xad,
  volume_down: 0xae,
  volume_up: 0xaf,
  media_next: 0xb0,
  media_prev: 0xb1,
  media_stop: 0xb2,
  media_play_pause: 0xb3,
};

function resolveVk(name: string): number | null {
  const lower = name.toLowerCase();
  if (lower in VK_MAP) return VK_MAP[lower];
  if (/^[a-z]$/.test(lower)) return lower.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(lower)) return lower.charCodeAt(0);
  const fMatch = /^f([1-9]|1[0-2])$/.exec(lower);
  if (fMatch) return 0x6f + Number(fMatch[1]);
  return null;
}

export class DesktopAdapter {
  private controlEnabled = false;
  private targetDisplay: Display | null = null;
  private frameWidth = 0;
  private frameHeight = 0;
  private helper: ChildProcessWithoutNullStreams | null = null;
  private helperReady = false;
  private helperQueue: Array<{ resolve: (ok: boolean) => void }> = [];
  private helperBuf = '';
  private dragging = false;

  constructor(private readonly callbacks: AdapterCallbacks) {}

  setControlEnabled(enabled: boolean): void {
    if (!enabled && this.controlEnabled) {
      this.releaseAll();
    }
    this.controlEnabled = enabled;
    this.callbacks.onLog(
      enabled ? 'warn' : 'info',
      enabled ? 'Desktop control ENABLED' : 'Desktop control disabled (read-only mode)',
      enabled ? 'Press Ctrl+Shift+X anytime to emergency-stop.' : undefined,
    );
  }

  isControlEnabled(): boolean {
    return this.controlEnabled;
  }

  setTargetDisplay(display: Display | null): void {
    this.targetDisplay = display;
  }

  setFrameSize(width: number, height: number): void {
    if (width > 0 && height > 0) {
      this.frameWidth = width;
      this.frameHeight = height;
    }
  }

  private mapPoint(x: number, y: number): { x: number; y: number } {
    if (!this.targetDisplay || this.frameWidth <= 0 || this.frameHeight <= 0) {
      return { x: Math.round(x), y: Math.round(y) };
    }
    const { bounds, scaleFactor } = this.targetDisplay;
    const physX = Math.round(bounds.x * scaleFactor);
    const physY = Math.round(bounds.y * scaleFactor);
    const physW = Math.round(bounds.width * scaleFactor);
    const physH = Math.round(bounds.height * scaleFactor);
    return {
      x: physX + Math.round((x / this.frameWidth) * physW),
      y: physY + Math.round((y / this.frameHeight) * physH),
    };
  }

  private ensureHelper(): Promise<boolean> {
    if (process.platform !== 'win32') return Promise.resolve(false);
    if (this.helper && this.helperReady) return Promise.resolve(true);

    return new Promise((resolve) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      );
      this.helper = child;
      this.helperReady = false;
      this.helperBuf = '';

      let settledReady = false;
      child.stdout.on('data', (chunk: Buffer) => {
        this.helperBuf += chunk.toString('utf8');
        let idx: number;
        while ((idx = this.helperBuf.indexOf('\n')) >= 0) {
          const line = this.helperBuf.slice(0, idx).trim();
          this.helperBuf = this.helperBuf.slice(idx + 1);
          if (!settledReady && line === 'READY') {
            settledReady = true;
            this.helperReady = true;
            resolve(true);
            continue;
          }
          const waiter = this.helperQueue.shift();
          if (waiter) waiter.resolve(line === 'OK');
        }
      });

      child.on('exit', () => {
        this.helper = null;
        this.helperReady = false;
        while (this.helperQueue.length) {
          this.helperQueue.shift()?.resolve(false);
        }
        if (!settledReady) {
          settledReady = true;
          resolve(false);
        }
      });

      child.stdin.write(`${WIN_INPUT_BOOTSTRAP}\n`);
    });
  }

  private async sendWinCommand(payload: Record<string, unknown>): Promise<boolean> {
    const ready = await this.ensureHelper();
    if (!ready || !this.helper) return false;
    return new Promise((resolve) => {
      this.helperQueue.push({ resolve });
      this.helper!.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  releaseAll(): void {
    this.dragging = false;
    if (this.helper && this.helperReady) {
      this.helper.stdin.write(`${JSON.stringify({ op: 'release' })}\n`);
    }
  }

  dispose(): void {
    this.releaseAll();
    if (this.helper) {
      try {
        this.helper.kill();
      } catch {
        // ignore
      }
      this.helper = null;
      this.helperReady = false;
    }
  }

  async dispatch(method: string, params: Record<string, unknown>): Promise<boolean> {
    // Display-only outputs always work, even in read-only mode
    if (method === 'skydive_label') {
      const text = typeof params.text === 'string' ? params.text : '';
      if (!text.trim()) return false;
      this.callbacks.onLabel(text);
      this.callbacks.onLog('info', 'Label', text);
      return true;
    }

    if (method === 'skydive_ink') {
      const ink: InkPayload = {
        clear: params.clear === true,
        xy: Array.isArray(params.xy) ? (params.xy as number[]) : undefined,
        color: typeof params.color === 'string' ? params.color : undefined,
        size: typeof params.size === 'number' ? params.size : undefined,
        text: typeof params.text === 'string' ? params.text : undefined,
      };
      this.callbacks.onInk(ink, this.frameWidth || 1, this.frameHeight || 1);
      this.callbacks.onLog('info', ink.clear ? 'Ink cleared' : 'Ink annotation', ink.text);
      return true;
    }

    if (method === 'skydive_cursor') {
      if (typeof params.x === 'number' && typeof params.y === 'number') {
        this.callbacks.onCursor({
          x: params.x,
          y: params.y,
          width: this.frameWidth || 1,
          height: this.frameHeight || 1,
        });
      }
      return true;
    }

    if (method === 'drag' && params.phase === 'cancel') {
      if (this.controlEnabled) this.releaseAll();
      this.callbacks.onLog('info', 'Drag cancelled');
      return true;
    }

    // Read-only guard for every input-mutating action
    const summary = JSON.stringify(
      Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'stream_id' && k !== 'input_window')),
    );

    if (!this.controlEnabled) {
      this.callbacks.onLog('blocked', `[read-only] ${method}`, summary);
      return true;
    }

    this.callbacks.onLog('cmd', method, summary);

    switch (method) {
      case 'click': {
        const pt = this.mapPoint(Number(params.x ?? 0), Number(params.y ?? 0));
        const button = params.mouse_button === 'right' ? 'right' : 'left';
        return this.sendWinCommand({ op: 'click', x: pt.x, y: pt.y, button });
      }
      case 'drag': {
        const phase = typeof params.phase === 'string' ? params.phase : '';
        if (phase === 'down') {
          this.dragging = true;
          const pt = this.mapPoint(Number(params.x ?? 0), Number(params.y ?? 0));
          return this.sendWinCommand({ op: 'down', x: pt.x, y: pt.y });
        }
        if (phase === 'move') {
          if (!this.dragging) return false;
          const pt = this.mapPoint(Number(params.x ?? 0), Number(params.y ?? 0));
          return this.sendWinCommand({ op: 'move', x: pt.x, y: pt.y });
        }
        if (phase === 'up') {
          this.dragging = false;
          const pt = this.mapPoint(Number(params.x ?? 0), Number(params.y ?? 0));
          return this.sendWinCommand({ op: 'up', x: pt.x, y: pt.y });
        }
        // One-shot drag (from_x, from_y -> to_x, to_y)
        const from = this.mapPoint(Number(params.from_x ?? 0), Number(params.from_y ?? 0));
        const to = this.mapPoint(Number(params.to_x ?? 0), Number(params.to_y ?? 0));
        await this.sendWinCommand({ op: 'down', x: from.x, y: from.y });
        await this.sendWinCommand({ op: 'move', x: to.x, y: to.y });
        return this.sendWinCommand({ op: 'up', x: to.x, y: to.y });
      }
      case 'skydive_scroll': {
        const usePos = params.x !== undefined && params.y !== undefined;
        const pt = usePos ? this.mapPoint(Number(params.x), Number(params.y)) : { x: -1, y: -1 };
        const dx = Math.round(Number(params.dx ?? 0));
        const dy = Math.round(Number(params.dy ?? 0));
        return this.sendWinCommand({ op: 'wheel', x: pt.x, y: pt.y, dx, dy });
      }
      case 'type_text': {
        const text = typeof params.text === 'string' ? params.text : '';
        if (!text) return false;
        return this.sendWinCommand({ op: 'text', text });
      }
      case 'press_key': {
        const raw = typeof params.key === 'string' ? params.key : '';
        if (!raw) return false;
        const parts = raw.split('+').map((p) => p.trim()).filter(Boolean);
        if (!parts.length) return false;
        const keyName = parts.pop()!;
        const keyVk = resolveVk(keyName);
        if (keyVk === null) {
          this.callbacks.onLog('warn', `Unsupported key: ${raw}`);
          return false;
        }
        const mods: number[] = [];
        for (const p of parts) {
          const vk = resolveVk(p);
          if (vk === null) {
            this.callbacks.onLog('warn', `Unsupported modifier: ${p}`);
            return false;
          }
          mods.push(vk);
        }
        return this.sendWinCommand({ op: 'chord', mods, key: keyVk });
      }
      default:
        this.callbacks.onLog('warn', `Unhandled dispatch method: ${method}`);
        return false;
    }
  }
}
