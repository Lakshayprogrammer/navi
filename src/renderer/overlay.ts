import type { CursorPayload, InkPayload, OverlayAnnotation, OverlayState } from './env.js';
import { inferMoodFromText, NaviMascot } from './mascot.js';

const canvas = document.getElementById('inkCanvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const cursorEl = document.getElementById('virtualCursor') as HTMLDivElement;
const pill = document.getElementById('pill') as HTMLDivElement;
const overlayMascotEl = document.getElementById('overlayMascot') as HTMLDivElement;
const pillText = document.getElementById('pillText') as HTMLSpanElement;
const pillMode = document.getElementById('pillMode') as HTMLSpanElement;

const overlayMascot = new NaviMascot(overlayMascotEl, { trackPointer: false });

let clearLabelTimer: number | null = null;
let fadeAnnotTimer: number | null = null;

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

resizeCanvas();
window.addEventListener('resize', resizeCanvas);

function drawCalloutPill(text: string, x: number, y: number, color: string): void {
  if (!text) return;
  ctx.save();
  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
  const padX = 10;
  const textW = ctx.measureText(text).width;
  const boxW = textW + padX * 2;
  const boxH = 26;
  const bx = Math.max(12, Math.min(window.innerWidth - boxW - 12, x - boxW / 2));
  const by = Math.max(58, Math.min(window.innerHeight - boxH - 12, y));

  ctx.fillStyle = 'rgba(11, 14, 22, 0.92)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 999);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f3f6fc';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + padX, by + boxH / 2 + 0.5);
  ctx.restore();
}

function drawAnnotation(a: OverlayAnnotation): void {
  if (a.kind === 'clear') {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    return;
  }

  const w = window.innerWidth;
  const h = window.innerHeight;
  const nx = (v: number) => (a.normalized ? (v / 1000) * w : v);
  const ny = (v: number) => (a.normalized ? (v / 1000) * h : v);
  const color = a.color ?? '#38bdf8';

  ctx.save();
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 16;
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (a.kind === 'circle') {
    const cx = nx(a.x);
    const cy = ny(a.y);
    const radius = a.normalized ? (a.r / 1000) * Math.min(w, h) : a.r;
    ctx.fillStyle = 'rgba(56, 189, 248, 0.10)';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(18, radius), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (a.label) drawCalloutPill(a.label, cx, cy - Math.max(18, radius) - 34, color);
  } else if (a.kind === 'highlight') {
    const rx = nx(a.x);
    const ry = ny(a.y);
    const rw = nx(a.w);
    const rh = ny(a.h);
    ctx.fillStyle = 'rgba(129, 140, 248, 0.16)';
    ctx.strokeStyle = '#818cf8';
    ctx.shadowColor = '#818cf8';
    ctx.beginPath();
    ctx.roundRect(rx, ry, Math.max(24, rw), Math.max(24, rh), 12);
    ctx.fill();
    ctx.stroke();
    if (a.label) drawCalloutPill(a.label, rx + rw / 2, ry - 34, '#818cf8');
  } else if (a.kind === 'arrow') {
    const x1 = nx(a.x1);
    const y1 = ny(a.y1);
    const x2 = nx(a.x2);
    const y2 = ny(a.y2);
    ctx.strokeStyle = '#34d399';
    ctx.shadowColor = '#34d399';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = 16;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
    if (a.label) drawCalloutPill(a.label, x1, y1 - 32, '#34d399');
  }

  ctx.restore();

  // Auto-fade old annotations after 18s so the screen stays clean
  if (fadeAnnotTimer !== null) window.clearTimeout(fadeAnnotTimer);
  fadeAnnotTimer = window.setTimeout(() => {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  }, 18_000);
}

function drawInk(ink: InkPayload, frameWidth: number, frameHeight: number): void {
  if (ink.clear) {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    return;
  }
  const xy = ink.xy;
  if (!xy || xy.length < 2) return;

  const sx = window.innerWidth / Math.max(1, frameWidth);
  const sy = window.innerHeight / Math.max(1, frameHeight);
  const color = ink.color || '#38bdf8';
  const size = ink.size || 4;

  if (ink.text) {
    drawCalloutPill(ink.text, xy[0] * sx, xy[1] * sy, color);
    return;
  }

  ctx.save();
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;
  ctx.lineWidth = Math.max(2.5, size);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(xy[0] * sx, xy[1] * sy);
  for (let i = 2; i < xy.length; i += 2) {
    ctx.lineTo(xy[i] * sx, xy[i + 1] * sy);
  }
  ctx.stroke();
  ctx.restore();
}

function updateCursor(payload: CursorPayload): void {
  const x = (payload.x / Math.max(1, payload.width)) * window.innerWidth;
  const y = (payload.y / Math.max(1, payload.height)) * window.innerHeight;
  cursorEl.hidden = false;
  cursorEl.style.transform = `translate(${x}px, ${y}px)`;
}

function updateState(state: OverlayState): void {
  const isSilent = state.speakEnabled === false;
  pillMode.textContent = isSilent ? 'SILENT' : state.controlEnabled ? 'CTRL' : 'GUIDE';
  pillMode.classList.toggle('live', !isSilent && state.controlEnabled);
  pillMode.classList.toggle('silent', isSilent);
  pill.classList.toggle('light', state.theme?.mode === 'light');
  if (state.theme?.accent) {
    pill.style.borderColor = state.theme.accent;
    pillMode.style.color = isSilent ? '#fb7185' : state.theme.accent;
    pillMode.style.borderColor = isSilent ? 'rgba(251, 113, 133, 0.55)' : state.theme.accent;
  } else {
    pill.style.borderColor = '';
    pillMode.style.color = '';
    pillMode.style.borderColor = '';
  }

  if (state.label) {
    const mood = inferMoodFromText(state.label);
    pill.classList.toggle('thinking', mood === 'thinking' || mood === 'guiding');
    pill.classList.toggle('acting', mood === 'acting');
    overlayMascot.setMood(mood);
    pillText.textContent = state.label;
    if (clearLabelTimer !== null) window.clearTimeout(clearLabelTimer);
    clearLabelTimer = window.setTimeout(() => {
      pillText.textContent = state.muted ? 'Mic muted' : 'Listening';
      pill.classList.remove('thinking', 'acting');
      overlayMascot.setMood(state.muted ? 'muted' : 'listening');
    }, 6500);
  } else if (state.sessionState === 'connecting') {
    pillText.textContent = 'Connecting…';
    pill.classList.add('thinking');
    pill.classList.remove('acting');
    overlayMascot.setMood('thinking');
  } else if (state.muted) {
    pillText.textContent = 'Mic muted';
    pill.classList.remove('thinking', 'acting');
    overlayMascot.setMood('muted');
  } else {
    pillText.textContent = 'Listening';
    pill.classList.remove('thinking', 'acting');
    overlayMascot.setMood('listening');
  }

  if (!state.visible) {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    cursorEl.hidden = true;
    overlayMascot.setMood('idle');
  }
}

window.dots.onOverlayState(updateState);
window.dots.onOverlayInk(({ ink, frameWidth, frameHeight }) => drawInk(ink, frameWidth, frameHeight));
window.dots.onOverlayAnnotation((annot) => drawAnnotation(annot));
window.dots.onOverlayCursor(updateCursor);
