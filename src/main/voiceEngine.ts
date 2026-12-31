import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export interface VoiceCallbacks {
  onStatus: (status: 'idle' | 'listening' | 'error', detail?: string) => void;
  onHearing?: (partial: string) => void;
  onTranscript: (text: string, confidence: number) => void;
}

const VOICE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = 1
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
  # Tuned for accurate full-sentence commands (emails, chats, search queries)
  $engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(850)
  $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(1050)
  $engine.BabbleTimeout = [TimeSpan]::FromSeconds(10)

  # 1. Exact command grammar (highest priority)
  $phrases = New-Object System.Speech.Recognition.Choices
  $cmdList = @(
    'navi', 'hey navi', 'hay navi', 'ok navi', 'okay navi', 'hello navi', 'hi navi',
    'yo navi', 'listen navi', 'wake up navi', 'good morning navi', 'good afternoon navi', 'good evening navi',
    'are you there', 'are you there navi',
    'hello', 'hi', 'hey', 'thank you', 'thanks', 'help', 'status', 'tasks', 'skills',
    'what time is it', 'what date is it', 'what is on my screen', 'screenshot', 'refresh preview',
    'scroll down', 'scroll up', 'page down', 'page up', 'go to top', 'go to bottom',
    'pause', 'resume', 'pause video', 'resume video', 'play pause',
    'next song', 'next video', 'previous song', 'previous video',
    'volume up', 'volume down', 'turn up volume', 'turn down volume', 'mute audio', 'unmute audio', 'louder', 'quieter',
    'fullscreen', 'exit fullscreen',
    'new tab', 'close tab', 'next tab', 'previous tab', 'refresh page', 'reload',
    'go back', 'go forward', 'address bar',
    'copy', 'paste', 'cut', 'undo', 'redo', 'select all', 'save', 'press enter', 'enter', 'escape',
    'send it', 'paste and send', 'reply mail', 'reply email', 'check mail', 'check email', 'open inbox', 'unread mail',
    'switch window', 'minimize window', 'maximize window', 'show desktop', 'close window',
    'clear annotations', 'clear memory', 'clear notes', 'notes', 'list notes',
    'work mode', 'focus mode', 'music mode', 'meeting prep', 'morning briefing', 'research mode'
  )
  foreach ($p in $cmdList) { $phrases.Add($p) }
  $cmdBuilder = New-Object System.Speech.Recognition.GrammarBuilder
  $cmdBuilder.Culture = $recInfo.Culture
  $cmdBuilder.Append($phrases)
  $cmdGrammar = New-Object System.Speech.Recognition.Grammar($cmdBuilder)
  $cmdGrammar.Name = 'NaviCommands'
  $cmdGrammar.Weight = 1.0
  $cmdGrammar.Priority = 12
  $engine.LoadGrammar($cmdGrammar)

  # 2. Structured verb + target grammar (open/close apps & sites reliably!)
  $openCloseVerbs = New-Object System.Speech.Recognition.Choices
  foreach ($v in @('open', 'launch', 'start', 'go to', 'close', 'quit', 'exit', 'hay navi open', 'hey navi open', 'ok navi open', 'hello navi open', 'hay navi close', 'hey navi close', 'ok navi close', 'hello navi close')) {
    $openCloseVerbs.Add($v)
  }
  $targets = New-Object System.Speech.Recognition.Choices
  foreach ($t in @(
    'youtube', 'github', 'gmail', 'mail', 'email', 'inbox', 'outlook', 'google', 'chatgpt',
    'whatsapp', 'whatsapp web', 'linkedin', 'reddit', 'instagram', 'facebook', 'twitter', 'netflix',
    'calendar', 'drive', 'docs', 'sheets', 'slides', 'maps', 'translate', 'notion', 'slack', 'figma',
    'amazon', 'flipkart', 'spotify', 'discord', 'telegram', 'zoom', 'teams',
    'notepad', 'calculator', 'explorer', 'file explorer', 'paint', 'task manager',
    'terminal', 'powershell', 'cmd', 'settings', 'vs code', 'vscode', 'code',
    'chrome', 'edge', 'firefox', 'brave', 'word', 'excel', 'powerpoint', 'clock', 'camera', 'snipping tool',
    'downloads', 'desktop', 'documents', 'pictures', 'music', 'videos', 'navi folder', 'tab', 'window',
    'wifi settings', 'bluetooth settings', 'sound settings', 'display settings', 'battery settings',
    'privacy settings', 'camera settings', 'microphone settings', 'apps settings', 'update settings',
    'network settings', 'storage settings', 'notification settings', 'theme settings', 'dark mode settings'
  )) {
    $targets.Add($t)
  }
  $ocBuilder = New-Object System.Speech.Recognition.GrammarBuilder
  $ocBuilder.Culture = $recInfo.Culture
  $ocBuilder.Append($openCloseVerbs)
  $ocBuilder.Append($targets)
  $ocGrammar = New-Object System.Speech.Recognition.Grammar($ocBuilder)
  $ocGrammar.Name = 'NaviOpenClose'
  $ocGrammar.Weight = 1.0
  $ocGrammar.Priority = 11
  $engine.LoadGrammar($ocGrammar)

  # 3. Free dictation grammar (for searches, songs, chats, emails, notes, AI questions)
  $dictation = New-Object System.Speech.Recognition.DictationGrammar
  $dictation.Name = 'Dictation'
  $dictation.Weight = 0.65
  $engine.LoadGrammar($dictation)

  $customGrammar = $null
  # Synchronized state shared safely across PowerShell event subscriber scopes!
  $script:vs = [hashtable]::Synchronized(@{
    listening = $false
    wantListening = $false
    isSpeaking = $false
  })

  function Start-NaviRecognition {
    if ($script:vs.listening -or $script:vs.isSpeaking) { return }
    try {
      $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
      $script:vs.listening = $true
    } catch {
      if ($_.Exception.Message -match 'while the recognizer is doing recognition') {
        $script:vs.listening = $true
      } else {
        throw
      }
    }
  }

  function Stop-NaviRecognition {
    if (-not $script:vs.listening) { return }
    try { $engine.RecognizeAsyncCancel() } catch {}
    $script:vs.listening = $false
  }

  # Track actual completion so restarting never races RecognizeAsyncCancel
  Register-ObjectEvent -InputObject $engine -EventName RecognizeCompleted -MessageData $script:vs -Action {
    $Event.MessageData.listening = $false
  } | Out-Null

  # Live partial transcript while user is speaking!
  Register-ObjectEvent -InputObject $engine -EventName SpeechHypothesized -MessageData $script:vs -Action {
    if ($Event.MessageData.isSpeaking) { return }
    $res = $Event.SourceEventArgs.Result
    if ($null -eq $res -or [string]::IsNullOrWhiteSpace($res.Text)) { return }
    $obj = @{ type = 'hearing'; text = $res.Text.Trim() } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($obj)
  } | Out-Null

  Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -MessageData $script:vs -Action {
    if ($Event.MessageData.isSpeaking) { return }
    $res = $Event.SourceEventArgs.Result
    if ($null -eq $res -or [string]::IsNullOrWhiteSpace($res.Text)) { return }
    $gName = if ($res.Grammar) { $res.Grammar.Name } else { '' }
    $minConf = if ($gName -eq 'NaviCommands' -or $gName -eq 'NaviOpenClose') { 0.32 } else { 0.40 }
    if ($res.Confidence -lt $minConf) { return }
    $clean = $res.Text.Trim().TrimEnd('.', '?', '!')
    if (-not $clean) { return }
    $obj = @{
      type = 'heard'
      text = $clean
      confidence = [Math]::Round($res.Confidence, 3)
      grammar = $gName
    } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($obj)
  } | Out-Null

  Register-ObjectEvent -InputObject $synth -EventName SpeakCompleted -MessageData $script:vs -Action {
    $st = $Event.MessageData
    $st.isSpeaking = $false
    if ($st.wantListening -and -not $st.listening) {
      Start-Sleep -Milliseconds 220
      try {
        $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
        $st.listening = $true
      } catch {
        if ($_.Exception.Message -match 'while the recognizer is doing recognition') {
          $st.listening = $true
        }
      }
    }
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
          $script:vs.wantListening = $true
          Start-NaviRecognition
          [Console]::Out.WriteLine('{"type":"status","state":"listening"}')
        }
        'stop' {
          $script:vs.wantListening = $false
          Stop-NaviRecognition
          [Console]::Out.WriteLine('{"type":"status","state":"idle"}')
        }
        'speak' {
          $msg = [string]$cmd.text
          if (-not [string]::IsNullOrWhiteSpace($msg)) {
            Stop-NaviRecognition
            $script:vs.isSpeaking = $true
            $synth.SpeakAsyncCancelAll()
            $synth.SpeakAsync($msg) | Out-Null
          }
        }
        'quiet' {
          $synth.SpeakAsyncCancelAll()
          $script:vs.isSpeaking = $false
        }
        'phrases' {
          if ($null -ne $customGrammar) {
            try { $engine.UnloadGrammar($customGrammar) } catch {}
            $customGrammar = $null
          }
          $customList = @($cmd.phrases | Where-Object { $_ -and $_.ToString().Trim().Length -gt 0 })
          if ($customList.Count -gt 0) {
            $ch = New-Object System.Speech.Recognition.Choices
            foreach ($cp in $customList) { $ch.Add($cp.ToString()) }
            $cb = New-Object System.Speech.Recognition.GrammarBuilder
            $cb.Culture = $recInfo.Culture
            $cb.Append($ch)
            $customGrammar = New-Object System.Speech.Recognition.Grammar($cb)
            $customGrammar.Name = 'NaviCommands'
            $customGrammar.Weight = 1.0
            $customGrammar.Priority = 14
            $engine.LoadGrammar($customGrammar)
          }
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
  private customPhrases: string[] = [];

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
              message?: string;
            };
            if (msg.type === 'ready') {
              if (this.customPhrases.length > 0) {
                this.send({ op: 'phrases', phrases: this.customPhrases });
              }
              done(true);
            } else if (msg.type === 'status') {
              this.listening = msg.state === 'listening';
              this.callbacks.onStatus(this.listening ? 'listening' : 'idle');
            } else if (msg.type === 'hearing' && msg.text) {
              this.callbacks.onHearing?.(msg.text);
            } else if (msg.type === 'heard' && msg.text) {
              this.callbacks.onTranscript(msg.text, typeof msg.confidence === 'number' ? msg.confidence : 0);
            } else if (msg.type === 'error') {
              this.callbacks.onStatus('error', msg.message ?? 'Voice error');
              done(false);
            }
          } catch {
            // ignore non-JSON output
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

  setCustomPhrases(phrases: string[]): void {
    this.customPhrases = phrases.map((p) => p.trim()).filter(Boolean).slice(0, 100);
    if (this.proc) {
      this.send({ op: 'phrases', phrases: this.customPhrases });
    }
  }

  stopSpeaking(): void {
    if (this.proc) {
      this.send({ op: 'quiet' });
    }
  }

  async speak(text: string): Promise<void> {
    if (!this.speakEnabled) return;
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 260);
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
