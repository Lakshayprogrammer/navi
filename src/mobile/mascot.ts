export type MascotMood =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'acting'
  | 'guiding'
  | 'happy'
  | 'error'
  | 'muted';

interface ShapeDef {
  /** 8 polar radii (angles 0..315° in 45° steps, normalized around radius 38) */
  radii: [number, number, number, number, number, number, number, number];
  scaleX: number;
  scaleY: number;
  tiltDeg: number;
  eyeSep: number;
  eyeW: number;
  eyeH: number;
  eyeY: number;
  eyeSkew: number;
  /** 0 = normal oval, 1 = happy crescent squint, -1 = worried slant */
  eyeStyle: number;
  gazeX: number;
  gazeY: number;
  bobAmp: number;
  bobSpeed: number;
}

const SHAPES: Record<MascotMood, ShapeDef> = {
  idle: {
    radii: [37, 38, 36, 37, 37, 38, 37, 38],
    scaleX: 1.0,
    scaleY: 0.99,
    tiltDeg: -6,
    eyeSep: 20.5,
    eyeW: 7.4,
    eyeH: 11.4,
    eyeY: -8.5,
    eyeSkew: -8,
    eyeStyle: 0,
    gazeX: 0,
    gazeY: 0,
    bobAmp: 2.2,
    bobSpeed: 1.6,
  },
  listening: {
    radii: [40, 35, 39, 36, 40, 35, 39, 36],
    scaleX: 1.05,
    scaleY: 0.96,
    tiltDeg: 0,
    eyeSep: 21.5,
    eyeW: 7.8,
    eyeH: 13.0,
    eyeY: -8.0,
    eyeSkew: -2,
    eyeStyle: 0,
    gazeX: 0,
    gazeY: -0.5,
    bobAmp: 3.4,
    bobSpeed: 3.4,
  },
  thinking: {
    radii: [38, 41, 33, 40, 34, 41, 35, 39],
    scaleX: 1.0,
    scaleY: 1.03,
    tiltDeg: 8,
    eyeSep: 19.5,
    eyeW: 6.8,
    eyeH: 9.8,
    eyeY: -10.0,
    eyeSkew: -4,
    eyeStyle: 0,
    gazeX: 6.5,
    gazeY: -5.5,
    bobAmp: 2.8,
    bobSpeed: 2.2,
  },
  speaking: {
    radii: [39, 37, 41, 37, 39, 37, 41, 37],
    scaleX: 1.02,
    scaleY: 1.04,
    tiltDeg: -3,
    eyeSep: 21.0,
    eyeW: 7.6,
    eyeH: 12.0,
    eyeY: -8.0,
    eyeSkew: -5,
    eyeStyle: 0,
    gazeX: 0,
    gazeY: 0,
    bobAmp: 4.0,
    bobSpeed: 5.6,
  },
  acting: {
    radii: [41, 33, 42, 33, 41, 33, 42, 33],
    scaleX: 1.04,
    scaleY: 1.0,
    tiltDeg: -10,
    eyeSep: 21.0,
    eyeW: 7.8,
    eyeH: 8.2,
    eyeY: -7.5,
    eyeSkew: -12,
    eyeStyle: 0,
    gazeX: 4.0,
    gazeY: 1.5,
    bobAmp: 3.0,
    bobSpeed: 4.8,
  },
  guiding: {
    radii: [43, 36, 33, 36, 43, 36, 33, 36],
    scaleX: 1.08,
    scaleY: 0.92,
    tiltDeg: 0,
    eyeSep: 23.0,
    eyeW: 8.0,
    eyeH: 10.6,
    eyeY: -7.0,
    eyeSkew: 0,
    eyeStyle: 0,
    gazeX: 0,
    gazeY: 2.0,
    bobAmp: 2.0,
    bobSpeed: 2.0,
  },
  happy: {
    radii: [40, 39, 36, 40, 40, 39, 36, 40],
    scaleX: 1.08,
    scaleY: 0.94,
    tiltDeg: 5,
    eyeSep: 21.5,
    eyeW: 8.0,
    eyeH: 4.5,
    eyeY: -8.5,
    eyeSkew: 0,
    eyeStyle: 1,
    gazeX: 0,
    gazeY: -1.5,
    bobAmp: 4.8,
    bobSpeed: 4.4,
  },
  error: {
    radii: [36, 40, 34, 41, 36, 39, 33, 41],
    scaleX: 1.02,
    scaleY: 0.95,
    tiltDeg: 11,
    eyeSep: 19.5,
    eyeW: 7.0,
    eyeH: 9.2,
    eyeY: -6.0,
    eyeSkew: 14,
    eyeStyle: -1,
    gazeX: -2.0,
    gazeY: 3.0,
    bobAmp: 1.6,
    bobSpeed: 6.5,
  },
  muted: {
    radii: [42, 37, 30, 37, 42, 37, 32, 37],
    scaleX: 1.06,
    scaleY: 0.84,
    tiltDeg: 0,
    eyeSep: 20.0,
    eyeW: 7.2,
    eyeH: 2.8,
    eyeY: -3.5,
    eyeSkew: 0,
    eyeStyle: 0,
    gazeX: 0,
    gazeY: 2.0,
    bobAmp: 1.0,
    bobSpeed: 0.9,
  },
};

function buildBlobPath(radii: number[], wobbleAmp: number, phase: number): string {
  const cx = 50;
  const cy = 50;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    const wobble = Math.sin(phase + i * 1.7) * wobbleAmp;
    const r = radii[i] + wobble;
    pts.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
  }
  const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  });
  const start = mid(pts[7], pts[0]);
  let d = `M ${start.x.toFixed(2)} ${start.y.toFixed(2)}`;
  for (let i = 0; i < 8; i++) {
    const p = pts[i];
    const next = pts[(i + 1) % 8];
    const m = mid(p, next);
    d += ` Q ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${m.x.toFixed(2)} ${m.y.toFixed(2)}`;
  }
  return `${d} Z`;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
let uidCounter = 0;

export class NaviMascot {
  private readonly host: HTMLElement;
  private readonly svg: SVGSVGElement;
  private readonly bodyGroup: SVGGElement;
  private readonly blobPath: SVGPathElement;
  private readonly rimPath: SVGPathElement;
  private readonly ringEl: SVGCircleElement;
  private readonly eyeGroup: SVGGElement;
  private readonly eyeL: SVGEllipseElement;
  private readonly eyeR: SVGEllipseElement;
  private readonly smileL: SVGPathElement;
  private readonly smileR: SVGPathElement;
  private readonly glintL: SVGCircleElement;
  private readonly glintR: SVGCircleElement;

  private mood: MascotMood = 'idle';
  private radii: number[] = [...SHAPES.idle.radii];
  private scaleX = SHAPES.idle.scaleX;
  private scaleY = SHAPES.idle.scaleY;
  private tilt = SHAPES.idle.tiltDeg;
  private eyeSep = SHAPES.idle.eyeSep;
  private eyeW = SHAPES.idle.eyeW;
  private eyeH = SHAPES.idle.eyeH;
  private eyeY = SHAPES.idle.eyeY;
  private eyeSkew = SHAPES.idle.eyeSkew;
  private gazeX = 0;
  private gazeY = 0;
  private pointerX = 0;
  private pointerY = 0;
  private hasPointer = false;
  private blinkAmount = 0;
  private nextBlinkAt = performance.now() + 2600;
  private blinkStart = 0;
  private rafId: number | null = null;
  private startAt = performance.now();
  private transientTimer: number | null = null;

  constructor(host: HTMLElement, opts: { trackPointer?: boolean } = {}) {
    this.host = host;
    const uid = `nm${++uidCounter}`;

    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.setAttribute('viewBox', '0 0 100 100');
    this.svg.setAttribute('class', 'navi-mascot-svg');
    this.svg.setAttribute('aria-hidden', 'true');

    const defs = document.createElementNS(SVG_NS, 'defs');
    defs.innerHTML = `
      <radialGradient id="${uid}-base" cx="52%" cy="22%" r="78%">
        <stop offset="0%" stop-color="#ffffff" />
        <stop offset="56%" stop-color="#eef0ff" />
        <stop offset="100%" stop-color="#d7c9ff" />
      </radialGradient>
      <radialGradient id="${uid}-pink" cx="22%" cy="76%" r="58%">
        <stop offset="0%" stop-color="#d56bff" stop-opacity="0.92" />
        <stop offset="48%" stop-color="#c084fc" stop-opacity="0.46" />
        <stop offset="100%" stop-color="#c084fc" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="${uid}-cyan" cx="82%" cy="62%" r="58%">
        <stop offset="0%" stop-color="#5ae4ff" stop-opacity="0.9" />
        <stop offset="52%" stop-color="#60a5fa" stop-opacity="0.34" />
        <stop offset="100%" stop-color="#60a5fa" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="${uid}-spec" cx="42%" cy="18%" r="42%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.95" />
        <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
      </radialGradient>
      <clipPath id="${uid}-clip">
        <path id="${uid}-clip-path" d="${buildBlobPath(this.radii, 0, 0)}" />
      </clipPath>
    `;
    this.svg.append(defs);

    this.ringEl = document.createElementNS(SVG_NS, 'circle');
    this.ringEl.setAttribute('cx', '50');
    this.ringEl.setAttribute('cy', '50');
    this.ringEl.setAttribute('r', '44');
    this.ringEl.setAttribute('class', 'mascot-ring');
    this.svg.append(this.ringEl);

    this.bodyGroup = document.createElementNS(SVG_NS, 'g');
    this.bodyGroup.setAttribute('class', 'mascot-body');

    this.blobPath = document.createElementNS(SVG_NS, 'path');
    this.blobPath.setAttribute('fill', `url(#${uid}-base)`);

    const pinkOverlay = document.createElementNS(SVG_NS, 'path');
    pinkOverlay.setAttribute('fill', `url(#${uid}-pink)`);
    pinkOverlay.dataset.sync = '1';

    const cyanOverlay = document.createElementNS(SVG_NS, 'path');
    cyanOverlay.setAttribute('fill', `url(#${uid}-cyan)`);
    cyanOverlay.dataset.sync = '1';

    const specOverlay = document.createElementNS(SVG_NS, 'path');
    specOverlay.setAttribute('fill', `url(#${uid}-spec)`);
    specOverlay.dataset.sync = '1';

    this.rimPath = document.createElementNS(SVG_NS, 'path');
    this.rimPath.setAttribute('fill', 'none');
    this.rimPath.setAttribute('stroke', 'rgba(255,255,255,0.82)');
    this.rimPath.setAttribute('stroke-width', '1.4');

    this.eyeGroup = document.createElementNS(SVG_NS, 'g');

    this.eyeL = document.createElementNS(SVG_NS, 'ellipse');
    this.eyeR = document.createElementNS(SVG_NS, 'ellipse');
    for (const el of [this.eyeL, this.eyeR]) {
      el.setAttribute('fill', '#160926');
      el.setAttribute('stroke', 'rgba(255,255,255,0.38)');
      el.setAttribute('stroke-width', '0.9');
    }

    this.glintL = document.createElementNS(SVG_NS, 'circle');
    this.glintR = document.createElementNS(SVG_NS, 'circle');
    for (const g of [this.glintL, this.glintR]) {
      g.setAttribute('fill', 'rgba(255,255,255,0.75)');
      g.setAttribute('r', '1.45');
    }

    this.smileL = document.createElementNS(SVG_NS, 'path');
    this.smileR = document.createElementNS(SVG_NS, 'path');
    for (const s of [this.smileL, this.smileR]) {
      s.setAttribute('fill', 'none');
      s.setAttribute('stroke', '#160926');
      s.setAttribute('stroke-width', '3.4');
      s.setAttribute('stroke-linecap', 'round');
      s.style.opacity = '0';
    }

    this.eyeGroup.append(this.eyeL, this.eyeR, this.glintL, this.glintR, this.smileL, this.smileR);
    this.bodyGroup.append(this.blobPath, pinkOverlay, cyanOverlay, specOverlay, this.rimPath, this.eyeGroup);
    this.svg.append(this.bodyGroup);

    this.host.innerHTML = '';
    this.host.append(this.svg);
    this.host.dataset.mood = this.mood;

    if (opts.trackPointer !== false) {
      window.addEventListener('pointermove', this.handlePointer, { passive: true });
      window.addEventListener('pointerleave', this.handlePointerLeave, { passive: true });
    }

    this.tick(performance.now());
  }

  private readonly handlePointer = (e: PointerEvent): void => {
    const rect = this.host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = (e.clientX - cx) / Math.max(120, window.innerWidth * 0.35);
    const dy = (e.clientY - cy) / Math.max(120, window.innerHeight * 0.35);
    this.pointerX = Math.max(-1, Math.min(1, dx));
    this.pointerY = Math.max(-1, Math.min(1, dy));
    this.hasPointer = true;
  };

  private readonly handlePointerLeave = (): void => {
    this.hasPointer = false;
  };

  setMood(mood: MascotMood, revertAfterMs?: number, fallbackMood: MascotMood = 'idle'): void {
    if (this.transientTimer !== null) {
      window.clearTimeout(this.transientTimer);
      this.transientTimer = null;
    }
    this.mood = mood;
    this.host.dataset.mood = mood;
    if (revertAfterMs && revertAfterMs > 0) {
      this.transientTimer = window.setTimeout(() => {
        this.transientTimer = null;
        this.mood = fallbackMood;
        this.host.dataset.mood = fallbackMood;
      }, revertAfterMs);
    }
  }

  getMood(): MascotMood {
    return this.mood;
  }

  private readonly tick = (now: number): void => {
    const t = (now - this.startAt) / 1000;
    const target = SHAPES[this.mood];
    const k = 0.14;

    for (let i = 0; i < 8; i++) {
      this.radii[i] = lerp(this.radii[i], target.radii[i], k);
    }
    this.scaleX = lerp(this.scaleX, target.scaleX, k);
    this.scaleY = lerp(this.scaleY, target.scaleY, k);
    this.tilt = lerp(this.tilt, target.tiltDeg, k);
    this.eyeSep = lerp(this.eyeSep, target.eyeSep, k);
    this.eyeW = lerp(this.eyeW, target.eyeW, k);
    this.eyeH = lerp(this.eyeH, target.eyeH, k);
    this.eyeY = lerp(this.eyeY, target.eyeY, k);
    this.eyeSkew = lerp(this.eyeSkew, target.eyeSkew, k);

    // Expressive gaze: cursor tracking in idle/listening/happy, autonomous glance otherwise
    let targetGazeX = target.gazeX;
    let targetGazeY = target.gazeY;
    if (this.mood === 'guiding') {
      targetGazeX = Math.sin(t * 2.2) * 8.5;
      targetGazeY = Math.cos(t * 1.4) * 2.0;
    } else if (this.mood === 'thinking') {
      targetGazeX = 5.5 + Math.sin(t * 1.8) * 2.5;
      targetGazeY = -5.5 + Math.cos(t * 1.2) * 1.5;
    } else if (this.mood === 'speaking') {
      targetGazeX = Math.sin(t * 4.5) * 1.8;
      targetGazeY = Math.sin(t * 8.2) * 1.2;
    } else if (this.hasPointer && (this.mood === 'idle' || this.mood === 'listening' || this.mood === 'happy')) {
      targetGazeX += this.pointerX * 9.0;
      targetGazeY += this.pointerY * 6.5;
    } else if (this.mood === 'idle') {
      targetGazeX += Math.sin(t * 0.7) * 3.0;
      targetGazeY += Math.cos(t * 0.5) * 1.6;
    }

    this.gazeX = lerp(this.gazeX, targetGazeX, 0.16);
    this.gazeY = lerp(this.gazeY, targetGazeY, 0.16);

    // Natural blinking
    if (this.mood !== 'muted' && this.mood !== 'happy') {
      if (this.blinkStart === 0 && now >= this.nextBlinkAt) {
        this.blinkStart = now;
      }
      if (this.blinkStart > 0) {
        const elapsed = now - this.blinkStart;
        if (elapsed < 170) {
          this.blinkAmount = Math.sin((elapsed / 170) * Math.PI);
        } else {
          this.blinkAmount = 0;
          this.blinkStart = 0;
          this.nextBlinkAt = now + 2600 + Math.random() * 2800;
        }
      }
    } else {
      this.blinkAmount = 0;
    }

    // Organic wobble & breathing
    const wobbleAmp = this.mood === 'speaking' ? 2.4 : this.mood === 'thinking' ? 1.8 : this.mood === 'acting' ? 2.0 : 0.7;
    const d = buildBlobPath(this.radii, wobbleAmp, t * (target.bobSpeed * 1.4));
    this.blobPath.setAttribute('d', d);
    this.rimPath.setAttribute('d', d);
    const overlays = this.bodyGroup.querySelectorAll<SVGPathElement>('path[data-sync="1"]');
    overlays.forEach((p) => p.setAttribute('d', d));

    const bobY = Math.sin(t * target.bobSpeed) * target.bobAmp;
    const speakPulse = this.mood === 'speaking' ? 1 + Math.sin(t * 14) * 0.05 : this.mood === 'listening' ? 1 + Math.sin(t * 5) * 0.03 : 1;
    const tiltOsc = this.mood === 'thinking' || this.mood === 'error' ? Math.sin(t * 3.5) * 4 : Math.sin(t * 1.1) * 2;
    this.bodyGroup.setAttribute(
      'transform',
      `translate(50 ${(50 + bobY).toFixed(2)}) rotate(${(this.tilt + tiltOsc).toFixed(2)}) scale(${(this.scaleX * speakPulse).toFixed(3)} ${(this.scaleY * speakPulse).toFixed(3)}) translate(-50 -50)`,
    );

    // Eyes
    const exL = 50 - this.eyeSep / 2 + this.gazeX;
    const exR = 50 + this.eyeSep / 2 + this.gazeX;
    const ey = 50 + this.eyeY + this.gazeY;
    const curH = Math.max(1.1, this.eyeH * (1 - this.blinkAmount * 0.88));
    const happyMode = this.mood === 'happy';

    this.eyeL.style.opacity = happyMode ? '0' : '1';
    this.eyeR.style.opacity = happyMode ? '0' : '1';
    this.glintL.style.opacity = happyMode || this.mood === 'muted' || this.blinkAmount > 0.4 ? '0' : '1';
    this.glintR.style.opacity = this.glintL.style.opacity;
    this.smileL.style.opacity = happyMode ? '1' : '0';
    this.smileR.style.opacity = happyMode ? '1' : '0';

    this.eyeL.setAttribute('cx', exL.toFixed(2));
    this.eyeL.setAttribute('cy', ey.toFixed(2));
    this.eyeL.setAttribute('rx', (this.eyeW / 2 * 1.6).toFixed(2));
    this.eyeL.setAttribute('ry', (curH / 2 * 1.55).toFixed(2));
    this.eyeL.setAttribute('transform', `rotate(${this.eyeSkew.toFixed(1)} ${exL.toFixed(2)} ${ey.toFixed(2)})`);

    this.eyeR.setAttribute('cx', exR.toFixed(2));
    this.eyeR.setAttribute('cy', ey.toFixed(2));
    this.eyeR.setAttribute('rx', (this.eyeW / 2 * 1.6).toFixed(2));
    this.eyeR.setAttribute('ry', (curH / 2 * 1.55).toFixed(2));
    this.eyeR.setAttribute('transform', `rotate(${(this.mood === 'error' ? -this.eyeSkew : this.eyeSkew).toFixed(1)} ${exR.toFixed(2)} ${ey.toFixed(2)})`);

    this.glintL.setAttribute('cx', (exL + this.gazeX * 0.08 - 1.3).toFixed(2));
    this.glintL.setAttribute('cy', (ey - curH * 0.25).toFixed(2));
    this.glintR.setAttribute('cx', (exR + this.gazeX * 0.08 - 1.3).toFixed(2));
    this.glintR.setAttribute('cy', (ey - curH * 0.25).toFixed(2));

    // Happy crescent arcs
    this.smileL.setAttribute('d', `M ${(exL - 5.2).toFixed(2)} ${(ey + 1.5).toFixed(2)} Q ${exL.toFixed(2)} ${(ey - 6.2).toFixed(2)} ${(exL + 5.2).toFixed(2)} ${(ey + 1.5).toFixed(2)}`);
    this.smileR.setAttribute('d', `M ${(exR - 5.2).toFixed(2)} ${(ey + 1.5).toFixed(2)} Q ${exR.toFixed(2)} ${(ey - 6.2).toFixed(2)} ${(exR + 5.2).toFixed(2)} ${(ey + 1.5).toFixed(2)}`);

    // Outer halo ring animation for listening/speaking/acting
    const ringShow = this.mood === 'listening' || this.mood === 'speaking' || this.mood === 'acting' || this.mood === 'guiding';
    this.ringEl.style.opacity = ringShow ? (0.35 + Math.sin(t * 5) * 0.2).toFixed(2) : '0';
    this.ringEl.setAttribute('r', (44 + (ringShow ? Math.sin(t * 4.5) * 3.5 : 0)).toFixed(2));

    this.rafId = window.requestAnimationFrame(this.tick);
  };

  dispose(): void {
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    if (this.transientTimer !== null) window.clearTimeout(this.transientTimer);
    window.removeEventListener('pointermove', this.handlePointer);
    window.removeEventListener('pointerleave', this.handlePointerLeave);
  }
}

export function inferMoodFromText(text: string, level?: string): MascotMood {
  const s = text.toLowerCase();
  if (level === 'error' || /error|failed|could not|blocked|invalid/.test(s)) return 'error';
  if (/muted/.test(s)) return 'muted';
  if (/thinking|connecting|analyzing/.test(s)) return 'thinking';
  if (/hearing|listening|voice started|ready/.test(s)) return 'listening';
  if (/seeing|circle|highlight|arrow|screen|guide/.test(s)) return 'guiding';
  if (/opened|closed|playing|searching|typing|scroll|draft|clicked|timer|running|started/.test(s)) return 'acting';
  if (/done|saved|connected|paired|success|welcome|hello|hi navi/.test(s)) return 'happy';
  return 'speaking';
}
