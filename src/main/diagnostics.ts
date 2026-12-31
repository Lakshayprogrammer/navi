import type { LogEntry } from './types';

export type DiagnosticStatus = 'ok' | 'warn' | 'error';

export type DiagnosticFixId =
  | 'seed_skills'
  | 'clear_memory'
  | 'start_hub'
  | 'use_ollama'
  | 'clear_logs';

export interface DiagnosticCheck {
  id: string;
  label: string;
  status: DiagnosticStatus;
  summary: string;
  latencyMs?: number;
  fixId?: DiagnosticFixId;
  fixLabel?: string;
}

export interface LogFinding {
  code: string;
  severity: DiagnosticStatus;
  count: number;
  title: string;
  suggestion: string;
  fixId?: DiagnosticFixId;
  fixLabel?: string;
}

export interface DiagnosticsReport {
  checkedAt: number;
  overall: DiagnosticStatus;
  totalLogs: number;
  errorCount: number;
  warnCount: number;
  cmdCount: number;
  checks: DiagnosticCheck[];
  findings: LogFinding[];
}

export function analyzeLogEntries(entries: LogEntry[]): {
  errorCount: number;
  warnCount: number;
  cmdCount: number;
  findings: LogFinding[];
} {
  let errorCount = 0;
  let warnCount = 0;
  let cmdCount = 0;

  let timeouts = 0;
  let authErrors = 0;
  let staleTunnels = 0;
  let unknownCmds = 0;
  let visionErrors = 0;
  let micCamErrors = 0;

  for (const e of entries) {
    if (e.level === 'error') errorCount += 1;
    else if (e.level === 'warn') warnCount += 1;
    else if (e.level === 'cmd') cmdCount += 1;

    const hay = `${e.title} ${e.detail ?? ''}`.toLowerCase();
    if (/timeout|timed out|aborted/.test(hay)) timeouts += 1;
    if (/\b401\b|\b403\b|unauthorized|forbidden|invalid.?api.?key|api key required/.test(hay)) authErrors += 1;
    if (/trycloudflare|tunnel.*expired|tunnel.*fail|connection failed|enotfound/.test(hay)) staleTunnels += 1;
    if (/unknown app|unknown command|could not understand|not recognized/.test(hay)) unknownCmds += 1;
    if (/vision|content safety|does not support images|\b503\b.*screen/.test(hay)) visionErrors += 1;
    if (/microphone|camera|not-allowed|permission denied/.test(hay)) micCamErrors += 1;
  }

  const findings: LogFinding[] = [];
  if (authErrors > 0) {
    findings.push({
      code: 'auth',
      severity: 'error',
      count: authErrors,
      title: 'API key or auth failures detected',
      suggestion: 'Check your Brain API key in the Brain tab, or switch temporarily to local Ollama.',
      fixId: 'use_ollama',
      fixLabel: 'Use Ollama',
    });
  }
  if (timeouts > 0) {
    findings.push({
      code: 'timeout',
      severity: 'warn',
      count: timeouts,
      title: 'Model or network timeouts detected',
      suggestion: 'Slow providers can stall replies. Switch to NVIDIA Nemotron VL or local qwen2.5:1.5b.',
      fixId: 'clear_memory',
      fixLabel: 'Clear Memory',
    });
  }
  if (staleTunnels > 0) {
    findings.push({
      code: 'tunnel',
      severity: 'warn',
      count: staleTunnels,
      title: 'Phone tunnel or connection drops detected',
      suggestion: 'Quick Tunnel URLs expire on restart. Restart Mobile Data (HTTPS) and re-scan the QR on your phone.',
    });
  }
  if (visionErrors > 0) {
    findings.push({
      code: 'vision',
      severity: 'warn',
      count: visionErrors,
      title: 'Vision / image-analysis errors detected',
      suggestion: 'Navi auto-retries text-only on HTTP 400/422/503, or pick a vision model like Nemotron VL / Gemini 2.5 Flash.',
    });
  }
  if (micCamErrors > 0) {
    findings.push({
      code: 'permissions',
      severity: 'warn',
      count: micCamErrors,
      title: 'Microphone or camera permission denials',
      suggestion: 'Grant Mic/Camera permissions in Windows Privacy settings or Navi Mobile → Settings.',
    });
  }
  if (unknownCmds >= 2) {
    findings.push({
      code: 'unknown',
      severity: 'warn',
      count: unknownCmds,
      title: 'Repeated unrecognized commands',
      suggestion: 'Train those phrases as custom workflows in the Train tab so Navi executes them reliably.',
    });
  }

  return { errorCount, warnCount, cmdCount, findings };
}

export async function probeHttpJson(
  url: string,
  timeoutMs = 2500,
): Promise<{ ok: boolean; status: number; latencyMs: number; body?: unknown; error?: string }> {
  const started = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const latencyMs = Date.now() - started;
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    return { ok: res.ok, status: res.status, latencyMs, body };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatReportText(report: DiagnosticsReport, recentLogs: LogEntry[]): string {
  const lines: string[] = [
    `Navi Diagnostics Report (${new Date(report.checkedAt).toISOString()})`,
    `Overall: ${report.overall.toUpperCase()} | Logs: ${report.totalLogs} (${report.errorCount} errors, ${report.warnCount} warnings, ${report.cmdCount} commands)`,
    '',
    'Checks:',
    ...report.checks.map(
      (c) => `- [${c.status.toUpperCase()}] ${c.label}: ${c.summary}${c.latencyMs !== undefined ? ` (${c.latencyMs}ms)` : ''}`,
    ),
  ];
  if (report.findings.length > 0) {
    lines.push('', 'Log Findings:');
    for (const f of report.findings) {
      lines.push(`- [${f.severity.toUpperCase()}] ${f.title} (×${f.count}) — ${f.suggestion}`);
    }
  }
  lines.push('', 'Recent Logs:');
  for (const e of recentLogs.slice(-30)) {
    lines.push(
      `[${new Date(e.ts).toLocaleTimeString()}] [${e.level.toUpperCase()}] ${e.title}${e.detail ? ` :: ${e.detail}` : ''}`,
    );
  }
  return lines.join('\n');
}
