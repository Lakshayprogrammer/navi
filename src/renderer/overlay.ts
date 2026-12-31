import type { CursorPayload, InkPayload, OverlayState } from './env.js';

const canvas = document.getElementById('inkCanvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const cursorEl = document.getElementById('virtualCursor') as HTMLDivElement;
const pillText = document.getElementById('pillText') as HTMLSpanElement;
const pillMode = document.getElementById('pillMode') as HTMLSpanElement;

let clearLabelTimer: number | null = null;

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

resizeCanvas();
window.addEventListener('resize', resizeCanvas);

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
    ctx.save();
    ctx.font = `600 ${Math.max(14, Math.round(size * Math.min(sx, sy)))}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = color;
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 6;
    ctx.fillText(ink.text, xy[0] * sx, xy[1] * sy);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, size);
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
  pillMode.textContent = state.controlEnabled ? 'CTRL' : 'RO';
  pillMode.classList.toggle('live', state.controlEnabled);

  if (state.label) {
    pillText.textContent = state.label;
    if (clearLabelTimer !== null) window.clearTimeout(clearLabelTimer);
    clearLabelTimer = window.setTimeout(() => {
      pillText.textContent = state.muted ? 'Mic muted' : 'Listening';
    }, 6500);
  } else if (state.sessionState === 'connecting') {
    pillText.textContent = 'Connecting…';
  } else if (state.muted) {
    pillText.textContent = 'Mic muted';
  } else {
    pillText.textContent = 'Listening';
  }

  if (!state.visible) {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    cursorEl.hidden = true;
  }
}

window.dots.onOverlayState(updateState);
window.dots.onOverlayInk(({ ink, frameWidth, frameHeight }) => drawInk(ink, frameWidth, frameHeight));
window.dots.onOverlayCursor(updateCursor);
