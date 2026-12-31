import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export interface VoiceCallbacks {
  onStatus: (status: 'idle' | 'listening' | 'error', detail?: string) => void;
  onTranscript: (text: string, confidence: number) => void;
}

const VOICE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = 0
$synth.Volume = 95

$engine = $null
try {
  $recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  $recInfo = $recognizers | Where-Object { $_.Culture.Name -eq 'en-US' } | Select-Object -First 1
  if (-not $recInfo) { $recInfo = $recognizers | Select-Object -First 1 }
  if (-not $recInfo) {
    [Console]::Out.WriteLine('ERROR:No Windows Speech recognizer installed')
    exit 1
  }
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($recInfo)
  $engine.SetInputToDefaultAudioDevice()
  $dictation = New-Object System.Speech.Recognition.DictationGrammar
  $engine.LoadGrammar($dictation)
  $engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(900)
  $engine.BabbleTimeout = [TimeSpan]::FromSeconds(8)

  $listening = $false
  $speaking = $false

  Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -Action {
    $res = $Event.SourceEventArgs.Result
    if ($null -ne $res -and -not [string]::IsNullOrWhiteSpace($res.Text)) {
      $obj = @{ type = 'heard'; text = $res.Text; confidence = [Math]::Round($res.Confidence, 3) } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($obj)
    }
  } | Out-Null

  Register-ObjectEvent -InputObject $synth -EventName SpeakCompleted -Action {
    [Console]::Out.WriteLine('{"type":"spoke"}')
  } | Out-Null

  [Console]::Out.WriteLine('{"type":"ready","recognizer":"' + $recInfo.Culture.Name + '"}')

  while ($null -ne ($line = [Console]::In.ReadLine())) {
    $line = $line.Trim()
    if (-not $line) { continue }
    try {
      $cmd = $line | ConvertFrom-Json
      switch ($cmd.op) {
        'start' {
          if (-not $listening) {
            $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
            $listening = $true
          }
          [Console]::Out.WriteLine('{"type":"status","state":"listening"}')
        }
        'stop' {
          if ($listening) {
            $engine.RecognizeAsyncCancel()
            $listening = $false
          }
          [Console]::Out.WriteLine('{"type":"status","state":"idle"}')
        }
        'speak' {
          $msg = [string]$cmd.text
          if (-not [string]::IsNullOrWhiteSpace($msg)) {
            $synth.SpeakAsyncCancelAll()
            $synth.SpeakAsync($msg) | Out-Null
          }
        }
        'quiet' {
          $synth.SpeakAsyncCancelAll()
        }
      }
    } catch {
      $err = @{ type = 'error'; message = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($err)
    }
  }
} catch {
  $err = @{ type = 'error'; message = $_.Exception.Message } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($err)
} finally {
  if ($null -ne $engine) {
    try { $engine.RecognizeAsyncCancel() } catch {}
    try { $engine.Dispose() } catch {}
  }
  try { $synth.Dispose() } catch {}
}
`;

export class WindowsVoiceEngine {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<boolean> | null = null;
  private buf = '';
  private listening = false;
  private speakEnabled = true;

  constructor(private readonly callbacks: VoiceCallbacks) {}

  isListening(): boolean {
    return this.listening;
  }

  setSpeakEnabled(enabled: boolean): void {
    this.speakEnabled = enabled;
    if (!enabled) this.send({ op: 'quiet' });
  }

  isSpeakEnabled(): boolean {
    return this.speakEnabled;
  }

  private ensureStarted(): Promise<boolean> {
    if (process.platform !== 'win32') {
      this.callbacks.onStatus('error', 'Offline voice engine requires Windows.');
      return Promise.resolve(false);
    }
    if (this.proc && this.readyPromise) return this.readyPromise;

    this.readyPromise = new Promise((resolve) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      );
      this.proc = child;
      this.buf = '';

      let settled = false;
      const done = (ok: boolean) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        this.buf += chunk.toString('utf8');
        let nl: number;
        while ((nl = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, nl).trim();
          this.buf = this.buf.slice(nl + 1);
          if (!line) continue;
          if (line.startsWith('ERROR:')) {
            this.callbacks.onStatus('error', line.slice(6));
            done(false);
            continue;
          }
          try {
            const msg = JSON.parse(line) as {
              type?: string;
              text?: string;
              confidence?: number;
              state?: string;
              recognizer?: string;
              message?: string;
            };
            if (msg.type === 'ready') {
              done(true);
            } else if (msg.type === 'status') {
              this.listening = msg.state === 'listening';
              this.callbacks.onStatus(this.listening ? 'listening' : 'idle');
            } else if (msg.type === 'heard' && msg.text) {
              this.callbacks.onTranscript(msg.text, typeof msg.confidence === 'number' ? msg.confidence : 0);
            } else if (msg.type === 'error') {
              this.callbacks.onStatus('error', msg.message ?? 'Voice error');
              done(false);
            }
          } catch {
            // ignore non-JSON output from PowerShell
          }
        }
      });

      child.on('exit', () => {
        this.proc = null;
        this.readyPromise = null;
        this.listening = false;
        this.callbacks.onStatus('idle');
        done(false);
      });

      // Encode script as single-line invoke via Base64 isn't needed with stdin `-Command -`
      child.stdin.write(`${VOICE_SCRIPT}\n`);
    });

    return this.readyPromise;
  }

  private send(payload: Record<string, unknown>): void {
    if (this.proc && this.proc.stdin.writable) {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    }
  }

  async startListening(): Promise<boolean> {
    const ok = await this.ensureStarted();
    if (!ok) return false;
    this.send({ op: 'start' });
    this.listening = true;
    return true;
  }

  stopListening(): void {
    if (!this.proc) {
      this.listening = false;
      this.callbacks.onStatus('idle');
      return;
    }
    this.send({ op: 'stop' });
    this.listening = false;
  }

  async speak(text: string): Promise<void> {
    if (!this.speakEnabled) return;
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 320);
    if (!clean) return;
    const ok = await this.ensureStarted();
    if (!ok) return;
    this.send({ op: 'speak', text: clean });
  }

  dispose(): void {
    this.listening = false;
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
      this.readyPromise = null;
    }
  }
}
