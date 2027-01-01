import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export interface VoiceCallbacks {
  onStatus: (status: 'idle' | 'listening' | 'error', detail?: string) => void;
  onWakeState?: (awake: boolean, seconds?: number) => void;
  onHearing?: (partial: string) => void;
  onRejected?: (heard?: string, confidence?: number) => void;
  onTranscript: (text: string, confidence: number) => void;
}

const VOICE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech

$csCode = @'
using System;
using System.Collections.Generic;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Text;
using System.Threading;

public class NaviVoiceHost : IDisposable
{
    private readonly object _sync = new object();
    private readonly SpeechRecognitionEngine _engine;
    private readonly SpeechSynthesizer _synth;
    private Grammar _wakeGrammar;
    private Grammar _cmdGrammar;
    private Grammar _ocGrammar;
    private Grammar _dictationGrammar;
    private Grammar _customGrammar;
    private Timer _awakeTimer;
    private bool _listening;
    private bool _wantListening;
    private bool _isSpeaking;
    private bool _awake;
    private bool _wakeAfterSpeak;
    private bool _disposed;
    private readonly System.Globalization.CultureInfo _culture;
    private const int WAKE_WINDOW_MS = 5000;
    private bool _retriedOnce;
    private string _lastHypothesis = "";

    public NaviVoiceHost()
    {
        var recs = SpeechRecognitionEngine.InstalledRecognizers();
        RecognizerInfo recInfo = null;
        foreach (var r in recs)
        {
            if (r.Culture.Name.Equals("en-US", StringComparison.OrdinalIgnoreCase))
            {
                recInfo = r;
                break;
            }
        }
        if (recInfo == null && recs.Count > 0) recInfo = recs[0];
        if (recInfo == null) throw new InvalidOperationException("No Windows Speech recognizer installed.");

        _culture = recInfo.Culture;
        _engine = new SpeechRecognitionEngine(recInfo);
        _engine.SetInputToDefaultAudioDevice();
        // Comfortable silence window so natural pauses never chop sentences mid-command
        _engine.EndSilenceTimeout = TimeSpan.FromMilliseconds(1250);
        _engine.EndSilenceTimeoutAmbiguous = TimeSpan.FromMilliseconds(1550);
        _engine.BabbleTimeout = TimeSpan.FromSeconds(15);

        LoadBaseGrammars();

        _synth = new SpeechSynthesizer();
        _synth.Rate = 2;
        _synth.Volume = 95;

        _engine.SpeechDetected += OnSpeechDetected;
        _engine.SpeechHypothesized += OnHypothesized;
        _engine.SpeechRecognized += OnRecognized;
        _engine.SpeechRecognitionRejected += OnRejected;
        _engine.RecognizeCompleted += OnRecognizeCompleted;
        _synth.SpeakCompleted += OnSpeakCompleted;

        Emit("{\"type\":\"ready\",\"recognizer\":\"" + Escape(recInfo.Culture.Name) + "\"}");
    }

    private void LoadBaseGrammars()
    {
        var wakePrefixList = new[]
        {
            "hello navi", "hay navi", "hey navi", "ok navi", "okay navi", "hi navi", "yo navi", "navi"
        };

        var inlineTargets = new[]
        {
            "youtube", "github", "gmail", "mail", "email", "inbox", "outlook", "google", "chatgpt",
            "whatsapp", "whatsapp web", "linkedin", "reddit", "instagram", "facebook", "twitter", "netflix",
            "calendar", "drive", "docs", "sheets", "slides", "maps", "translate", "notion", "slack", "figma",
            "amazon", "flipkart", "spotify", "discord", "telegram", "zoom", "teams", "vlc", "obs", "steam", "postman",
            "notepad", "calculator", "explorer", "file explorer", "paint", "task manager", "photos", "store",
            "terminal", "powershell", "cmd", "settings", "vs code", "vscode", "code",
            "chrome", "browser", "edge", "firefox", "brave", "word", "excel", "powerpoint", "clock", "camera", "snipping tool",
            "downloads", "desktop", "documents", "pictures", "music", "videos", "navi folder", "tab", "window",
            "wifi settings", "bluetooth settings", "sound settings", "display settings", "battery settings",
            "privacy settings", "camera settings", "microphone settings", "apps settings", "update settings",
            "network settings", "storage settings", "notification settings", "theme settings", "dark mode settings"
        };

        var cmdList = new[]
        {
            "hello", "hi", "hey", "thank you", "thanks", "help", "status", "tasks", "skills",
            "what time is it", "what date is it", "what is on my screen", "screenshot", "refresh preview",
            "scroll down", "scroll up", "page down", "page up", "go to top", "go to bottom",
            "pause", "resume", "pause video", "resume video", "play pause", "play current video", "resume current video", "continue video", "stop video",
            "next song", "next video", "previous song", "previous video",
            "volume up", "volume down", "turn up volume", "turn down volume", "mute audio", "unmute audio", "louder", "quieter",
            "fullscreen", "exit fullscreen",
            "new tab", "close tab", "next tab", "previous tab", "refresh page", "reload",
            "go back", "go forward", "address bar",
            "copy", "paste", "cut", "undo", "redo", "select all", "save", "press enter", "enter", "escape",
            "send it", "paste and send", "yes", "no", "cancel", "stop",
            "reply mail", "reply email", "check mail", "check email", "open inbox", "unread mail",
            "switch window", "minimize window", "maximize window", "show desktop", "close window",
            "clear annotations", "clear memory", "clear notes", "notes", "list notes",
            "read clipboard", "organize downloads", "tidy downloads", "organize desktop", "reminders",
            "silent mode", "quiet mode", "speak mode", "mute assistant", "unmute assistant", "sound on",
            "overlay light", "overlay dark", "overlay reset",
            "overlay color purple", "overlay color cyan", "overlay color blue", "overlay color green",
            "overlay color amber", "overlay color pink", "overlay color red", "overlay color white",
            "work mode", "focus mode", "music mode", "meeting prep", "morning briefing", "research mode",
            "video mode", "system check", "analyze logs", "health check",
            "open video 1", "open video 2", "open video 3", "open first video", "open second video", "open third video"
        };

        // Stage 1: ALWAYS-ON Wake grammar — accepts bare wake OR wake + ANY structured command in ONE breath!
        var wakePrefix = new Choices(wakePrefixList);
        var wakeBody = new GrammarBuilder { Culture = _culture };
        wakeBody.Append(wakePrefix);

        var wakeInlineCmd = new GrammarBuilder { Culture = _culture };
        wakeInlineCmd.Append(new Choices(wakePrefixList));
        wakeInlineCmd.Append(new Choices(cmdList));

        var wakeInlineOc = new GrammarBuilder { Culture = _culture };
        wakeInlineOc.Append(new Choices(wakePrefixList));
        wakeInlineOc.Append(new Choices(new[] { "open", "launch", "start", "go to", "close", "quit", "exit" }));
        wakeInlineOc.Append(new Choices(inlineTargets));

        var wakeChoices = new Choices();
        wakeChoices.Add(wakeBody);
        wakeChoices.Add(wakeInlineCmd);
        wakeChoices.Add(wakeInlineOc);

        _wakeGrammar = new Grammar(wakeChoices) { Name = "NaviWake", Weight = 1.0f, Priority = 20 };
        _engine.LoadGrammar(_wakeGrammar);

        // Stage 2: Command grammars — enabled ONLY during the 5-second awake window!
        var cmdBuilder = new GrammarBuilder(new Choices(cmdList)) { Culture = _culture };
        _cmdGrammar = new Grammar(cmdBuilder) { Name = "NaviCommands", Weight = 1.0f, Priority = 14, Enabled = false };
        _engine.LoadGrammar(_cmdGrammar);

        var ocBuilder = new GrammarBuilder { Culture = _culture };
        ocBuilder.Append(new Choices(new[] { "open", "launch", "start", "go to", "close", "quit", "exit" }));
        ocBuilder.Append(new Choices(inlineTargets));
        _ocGrammar = new Grammar(ocBuilder) { Name = "NaviOpenClose", Weight = 1.0f, Priority = 13, Enabled = false };
        _engine.LoadGrammar(_ocGrammar);

        _dictationGrammar = new DictationGrammar { Name = "Dictation", Weight = 0.35f, Enabled = false };
        _engine.LoadGrammar(_dictationGrammar);
    }

    private void SetAwakeGrammars(bool awake)
    {
        try
        {
            _cmdGrammar.Enabled = awake;
            _ocGrammar.Enabled = awake;
            _dictationGrammar.Enabled = awake;
            if (_customGrammar != null) _customGrammar.Enabled = awake;
        }
        catch { }
    }

    private void PauseAwakeTimerWhileSpeaking()
    {
        lock (_sync)
        {
            if (_awake && _awakeTimer != null)
            {
                _awakeTimer.Dispose();
                _awakeTimer = null;
            }
        }
    }

    private void EnterAwakeWindow(bool startTimer)
    {
        lock (_sync)
        {
            _awake = true;
            _retriedOnce = false;
            _lastHypothesis = "";
            SetAwakeGrammars(true);
            if (_awakeTimer != null) { _awakeTimer.Dispose(); _awakeTimer = null; }
            if (startTimer)
            {
                _awakeTimer = new Timer(_ => ExitAwakeWindow(true), null, WAKE_WINDOW_MS, Timeout.Infinite);
            }
        }
        Emit("{\"type\":\"wake\",\"active\":true,\"seconds\":5}");
    }

    private void OnSpeechDetected(object sender, SpeechDetectedEventArgs e)
    {
        bool awakeNow;
        lock (_sync)
        {
            if (_isSpeaking || _disposed) return;
            awakeNow = _awake;
        }
        if (awakeNow)
        {
            PauseAwakeTimerWhileSpeaking();
            Emit("{\"type\":\"hearing\",\"text\":\"Listening…\"}");
        }
    }

    private void OnRejected(object sender, SpeechRecognitionRejectedEventArgs e)
    {
        bool shouldRetry = false;
        string lastHyp;
        lock (_sync)
        {
            if (_isSpeaking || _disposed || !_awake) return;
            lastHyp = _lastHypothesis;
            _lastHypothesis = "";
            if (!_retriedOnce)
            {
                _retriedOnce = true;
                shouldRetry = true;
                if (_awakeTimer != null) { _awakeTimer.Dispose(); _awakeTimer = null; }
                _awakeTimer = new Timer(_ => ExitAwakeWindow(true), null, WAKE_WINDOW_MS, Timeout.Infinite);
            }
        }
        Emit("{\"type\":\"rejected\",\"heard\":\"" + Escape(lastHyp) + "\"}");
        if (shouldRetry)
        {
            Emit("{\"type\":\"hearing\",\"text\":\"Didn't catch that — say it again (5s)…\"}");
        }
    }

    private void ExitAwakeWindow(bool notify)
    {
        bool changed = false;
        lock (_sync)
        {
            if (_awakeTimer != null) { _awakeTimer.Dispose(); _awakeTimer = null; }
            if (_awake)
            {
                _awake = false;
                SetAwakeGrammars(false);
                changed = true;
            }
        }
        if (changed && notify)
        {
            Emit("{\"type\":\"wake\",\"active\":false}");
        }
    }

    private static string Escape(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length + 8);
        foreach (var ch in s)
        {
            switch (ch)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (ch >= 32) sb.Append(ch);
                    break;
            }
        }
        return sb.ToString();
    }

    private static void Emit(string json)
    {
        lock (Console.Out)
        {
            Console.Out.WriteLine(json);
            Console.Out.Flush();
        }
    }

    private void OnHypothesized(object sender, SpeechHypothesizedEventArgs e)
    {
        bool show = false;
        lock (_sync) { show = !_isSpeaking && !_disposed && _awake; }
        if (!show) return;
        PauseAwakeTimerWhileSpeaking();
        if (e.Result == null || string.IsNullOrWhiteSpace(e.Result.Text)) return;
        var txt = e.Result.Text.Trim();
        lock (_sync) { _lastHypothesis = txt; }
        Emit("{\"type\":\"hearing\",\"text\":\"" + Escape(txt) + "\"}");
    }

    private void OnRecognized(object sender, SpeechRecognizedEventArgs e)
    {
        bool awakeNow;
        lock (_sync)
        {
            if (_isSpeaking || _disposed) return;
            awakeNow = _awake;
        }
        var res = e.Result;
        if (res == null || string.IsNullOrWhiteSpace(res.Text)) return;
        var gName = res.Grammar != null ? res.Grammar.Name : "";
        var clean = res.Text.Trim().TrimEnd('.', '?', '!');
        if (clean.Length == 0) return;

        // Stage 1: Wake-only gating when sleeping!
        if (!awakeNow)
        {
            if (gName != "NaviWake" || res.Confidence < 0.52f) return;
            var lower = clean.ToLowerInvariant();
            var isBareWake = lower == "navi" || lower == "hello navi" || lower == "hay navi" ||
                             lower == "hey navi" || lower == "ok navi" || lower == "okay navi" ||
                             lower == "hi navi" || lower == "yo navi";
            var conf = Math.Round(res.Confidence, 3).ToString(System.Globalization.CultureInfo.InvariantCulture);
            if (isBareWake)
            {
                lock (_sync) { _wakeAfterSpeak = true; }
                EnterAwakeWindow(false);
                Emit("{\"type\":\"heard\",\"text\":\"" + Escape(clean) + "\",\"confidence\":" + conf + ",\"grammar\":\"NaviWake\"}");
                return;
            }
            // Inline wake + command (e.g. "hay navi open browser") — run right away, stay in sleep afterward!
            Emit("{\"type\":\"heard\",\"text\":\"" + Escape(clean) + "\",\"confidence\":" + conf + ",\"grammar\":\"NaviWake\"}");
            return;
        }

        // Stage 2: Awake for 5 FULL seconds — never silently drop structured commands!
        var minConf = (gName == "NaviCommands" || gName == "NaviOpenClose" || gName == "NaviWake") ? 0.28f : 0.44f;
        if (res.Confidence < minConf)
        {
            var cLow = Math.Round(res.Confidence, 3).ToString(System.Globalization.CultureInfo.InvariantCulture);
            Emit("{\"type\":\"rejected\",\"heard\":\"" + Escape(clean) + "\",\"confidence\":" + cLow + "}");
            return;
        }
        if (gName == "Dictation" && clean.Length < 2 && !char.IsDigit(clean[0]))
        {
            OnRejected(sender, null);
            return;
        }

        var cLower = clean.ToLowerInvariant();
        if (cLower == "navi" || cLower == "hello navi" || cLower == "hay navi" || cLower == "hey navi")
        {
            // Refresh the full 5-second window
            EnterAwakeWindow(true);
            return;
        }

        // Command received — close the 5s window and return to wake-only standby!
        ExitAwakeWindow(true);
        var cVal = Math.Round(res.Confidence, 3).ToString(System.Globalization.CultureInfo.InvariantCulture);
        Emit("{\"type\":\"heard\",\"text\":\"" + Escape(clean) + "\",\"confidence\":" + cVal + ",\"grammar\":\"" + Escape(gName) + "\"}");
    }

    private void OnRecognizeCompleted(object sender, RecognizeCompletedEventArgs e)
    {
        bool shouldRestart = false;
        lock (_sync)
        {
            _listening = false;
            shouldRestart = !_disposed && _wantListening && !_isSpeaking;
        }
        if (shouldRestart)
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Thread.Sleep(180);
                StartInternal();
            });
        }
    }

    private void OnSpeakCompleted(object sender, SpeakCompletedEventArgs e)
    {
        bool shouldRestart = false;
        bool openWakeWindow = false;
        lock (_sync)
        {
            _isSpeaking = false;
            shouldRestart = !_disposed && _wantListening && !_listening;
            openWakeWindow = _wakeAfterSpeak && !_disposed && _wantListening;
            _wakeAfterSpeak = false;
        }
        Emit("{\"type\":\"spoke\"}");
        if (shouldRestart)
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Thread.Sleep(70);
                StartInternal();
                if (openWakeWindow)
                {
                    // Start the FULL 5-second countdown AFTER mic is live again!
                    EnterAwakeWindow(true);
                }
            });
        }
        else if (openWakeWindow)
        {
            EnterAwakeWindow(true);
        }
    }

    private void StartInternal()
    {
        lock (_sync)
        {
            if (_disposed || _listening || _isSpeaking || !_wantListening) return;
            try
            {
                _engine.RecognizeAsync(RecognizeMode.Multiple);
                _listening = true;
            }
            catch (InvalidOperationException ex)
            {
                if (ex.Message.IndexOf("doing recognition", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    _listening = true;
                }
                else
                {
                    Emit("{\"type\":\"error\",\"message\":\"" + Escape(ex.Message) + "\"}");
                }
            }
            catch (Exception ex)
            {
                Emit("{\"type\":\"error\",\"message\":\"" + Escape(ex.Message) + "\"}");
            }
        }
    }

    public void Start()
    {
        lock (_sync) { _wantListening = true; }
        StartInternal();
        Emit("{\"type\":\"status\",\"state\":\"listening\"}");
    }

    public void Stop()
    {
        lock (_sync)
        {
            _wantListening = false;
            if (_listening)
            {
                try { _engine.RecognizeAsyncCancel(); } catch { }
                _listening = false;
            }
        }
        Emit("{\"type\":\"status\",\"state\":\"idle\"}");
    }

    public void Speak(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return;
        lock (_sync)
        {
            if (_disposed) return;
            if (_listening)
            {
                try { _engine.RecognizeAsyncCancel(); } catch { }
                _listening = false;
            }
            _isSpeaking = true;
            _synth.SpeakAsyncCancelAll();
            _synth.SpeakAsync(text);
        }
    }

    public void Quiet()
    {
        lock (_sync)
        {
            if (_disposed) return;
            _synth.SpeakAsyncCancelAll();
            _isSpeaking = false;
        }
        StartInternal();
    }

    public void SetCustomPhrases(string[] list)
    {
        lock (_sync)
        {
            if (_disposed) return;
            if (_customGrammar != null)
            {
                try { _engine.UnloadGrammar(_customGrammar); } catch { }
                _customGrammar = null;
            }
            var valid = new List<string>();
            if (list != null)
            {
                foreach (var item in list)
                {
                    if (!string.IsNullOrWhiteSpace(item)) valid.Add(item.Trim());
                }
            }
            if (valid.Count > 0)
            {
                var ch = new Choices(valid.ToArray());
                var cb = new GrammarBuilder(ch) { Culture = _culture };
                _customGrammar = new Grammar(cb) { Name = "NaviCommands", Weight = 1.0f, Priority = 14, Enabled = _awake };
                _engine.LoadGrammar(_customGrammar);
            }
        }
    }

    public void Dispose()
    {
        lock (_sync)
        {
            if (_disposed) return;
            _disposed = true;
            _wantListening = false;
            if (_awakeTimer != null) { _awakeTimer.Dispose(); _awakeTimer = null; }
        }
        try { _engine.RecognizeAsyncCancel(); } catch { }
        try { _synth.SpeakAsyncCancelAll(); } catch { }
        try { _engine.Dispose(); } catch { }
        try { _synth.Dispose(); } catch { }
    }
}
'@

$voiceHost = $null
try {
  Add-Type -TypeDefinition $csCode -ReferencedAssemblies System.Speech
  $voiceHost = New-Object NaviVoiceHost
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    $line = $line.Trim()
    if (-not $line) { continue }
    try {
      $cmd = $line | ConvertFrom-Json
      switch ($cmd.op) {
        'start' { $voiceHost.Start() }
        'stop' { $voiceHost.Stop() }
        'speak' { $voiceHost.Speak([string]$cmd.text) }
        'quiet' { $voiceHost.Quiet() }
        'phrases' {
          $arr = @($cmd.phrases | Where-Object { $_ -and $_.ToString().Trim().Length -gt 0 } | ForEach-Object { $_.ToString() })
          $voiceHost.SetCustomPhrases([string[]]$arr)
        }
      }
    } catch {
      $err = @{ type = 'error'; message = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($err)
      [Console]::Out.Flush()
    }
  }
} catch {
  $err = @{ type = 'error'; message = $_.Exception.Message } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($err)
  [Console]::Out.Flush()
} finally {
  if ($null -ne $voiceHost) { $voiceHost.Dispose() }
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
          try {
            const msg = JSON.parse(line) as {
              type?: string;
              text?: string;
              heard?: string;
              confidence?: number;
              state?: string;
              active?: boolean;
              seconds?: number;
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
            } else if (msg.type === 'wake') {
              this.callbacks.onWakeState?.(Boolean(msg.active), typeof msg.seconds === 'number' ? msg.seconds : undefined);
            } else if (msg.type === 'hearing' && msg.text) {
              this.callbacks.onHearing?.(msg.text);
            } else if (msg.type === 'rejected') {
              this.callbacks.onRejected?.(msg.heard, typeof msg.confidence === 'number' ? msg.confidence : undefined);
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

      child.stderr.on('data', (chunk: Buffer) => {
        const err = chunk.toString('utf8').trim();
        if (err) this.callbacks.onStatus('error', err.slice(0, 220));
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
