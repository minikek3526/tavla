import type { SoundEngine } from '../audio/soundEngine';

/**
 * Physics constants recovered via REA (`capture_browser_scenario`) from
 * Three.js + Cannon.js reference DiceBox.js & DicePreset.js, adapted for
 * 60/120 FPS GPU CSS-3D & Canvas compositing.
 */
export const REA_DICE_PHYSICS = {
  GRAVITY_Z: -9.8 * 800,
  FIXED_DT: 1 / 60,
  RESTITUTION_FELT: 0.5,
  RESTITUTION_RAIL: 0.72,
  RESTITUTION_DIE_DIE: 0.5,
  LINEAR_DAMPING: 0.1,
  ANGULAR_DAMPING: 0.1,
  DICE_MASS: 300,
  DICE_INERTIA: 13,
  THROW_ANGLE_SPREAD: Math.PI / 5,
  SWIPE_MIN_AREA_RATIO: 0.01,
  SWIPE_TIME_CAP_MS: 2000,
  SWIPE_BOOST_REF_MS: 2500,
  SOUND_MIN_SPEED: 250,
  SOUND_MAX_SPEED: 12000,
  SOUND_COOLDOWN_MS: 18,
} as const;

export interface ThrowVector {
  vx: number;
  vy: number;
  originRatioX: number;
  originRatioY: number;
  isFlick: boolean;
}

let activeDiceToken = 0;
let activeDiceRaf: number | null = null;
let activeDiceResolve: (() => void) | null = null;

export function cancelDiceRollAnimation(): void {
  activeDiceToken++;
  if (activeDiceRaf !== null) {
    cancelAnimationFrame(activeDiceRaf);
    activeDiceRaf = null;
  }
  if (activeDiceResolve) {
    const r = activeDiceResolve;
    activeDiceResolve = null;
    r();
  }
}

let activeCheckerToken = 0;
let activeCheckerRaf: number | null = null;
let activeCheckerFadeTimer: number | null = null;
let activeCheckerFlyer: HTMLElement | null = null;
let activeCheckerResolve: (() => void) | null = null;

export function cancelCheckerAnimations(trailCanvas?: HTMLCanvasElement): void {
  activeCheckerToken++;
  if (activeCheckerRaf !== null) {
    cancelAnimationFrame(activeCheckerRaf);
    activeCheckerRaf = null;
  }
  if (activeCheckerFadeTimer !== null) {
    clearTimeout(activeCheckerFadeTimer);
    activeCheckerFadeTimer = null;
  }
  if (activeCheckerFlyer) {
    activeCheckerFlyer.remove();
    activeCheckerFlyer = null;
  }
  if (trailCanvas) {
    const ctx = trailCanvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, trailCanvas.width, trailCanvas.height);
  }
  if (activeCheckerResolve) {
    const r = activeCheckerResolve;
    activeCheckerResolve = null;
    r();
  }
}

export interface DiceVisualHandles {
  wrapper: HTMLElement;
  cube: HTMLElement;
  shadow: HTMLElement;
}

const FACE_TARGET_ANGLES: Record<number, { rx: number; ry: number }> = {
  1: { rx: 0, ry: 0 },
  2: { rx: 0, ry: -90 },
  3: { rx: -90, ry: 0 },
  4: { rx: 90, ry: 0 },
  5: { rx: 0, ry: 90 },
  6: { rx: 0, ry: 180 },
};

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function rotateVec(x: number, y: number, angleRad: number): { x: number; y: number } {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return { x: x * c - y * s, y: x * s + y * c };
}

export function buildClickThrowVector(width: number, height: number): ThrowVector {
  const dirX = (Math.random() * 1.4 - 0.7) * width;
  const dirY = (Math.random() * 1.4 - 0.7) * height;
  const len = Math.max(40, Math.hypot(dirX, dirY));
  const boost = (Math.random() * 0.9 + 2.4) * Math.min(width, height);
  return {
    vx: (dirX / len) * boost,
    vy: (dirY / len) * boost,
    originRatioX: dirX >= 0 ? 0.15 : 0.85,
    originRatioY: dirY >= 0 ? 0.22 : 0.78,
    isFlick: false,
  };
}

export function buildFlickThrowVector(
  dx: number,
  dy: number,
  durationMs: number,
  startX: number,
  startY: number,
  width: number,
  height: number
): ThrowVector {
  const dist = Math.hypot(dx, dy);
  const minDist = Math.sqrt(width * height * REA_DICE_PHYSICS.SWIPE_MIN_AREA_RATIO);
  if (dist < minDist) {
    return buildClickThrowVector(width, height);
  }
  const clampedDt = Math.min(REA_DICE_PHYSICS.SWIPE_TIME_CAP_MS, Math.max(16, durationMs));
  const boost =
    Math.sqrt(
      (REA_DICE_PHYSICS.SWIPE_BOOST_REF_MS - clampedDt) / REA_DICE_PHYSICS.SWIPE_BOOST_REF_MS
    ) *
    dist *
    2.6;

  return {
    vx: (dx / dist) * Math.max(420, Math.min(2600, boost)),
    vy: (dy / dist) * Math.max(420, Math.min(2600, boost)),
    originRatioX: Math.max(0.08, Math.min(0.92, startX / Math.max(1, width))),
    originRatioY: Math.max(0.08, Math.min(0.92, startY / Math.max(1, height))),
    isFlick: true,
  };
}

interface SimDie {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  targetRx: number;
  targetRy: number;
  targetRz: number;
  bounces: number;
  settled: boolean;
}

/**
 * Runs a 60/120 FPS GPU-composited (`translate3d` + `rotateX/Y/Z`) 3D physics roll
 * for 1 or 2 dice inside `arenaBounds` and resolves when all dice settle on their
 * exact CSPRNG face values.
 */
export function animatePhysicsDiceRoll(
  values: number[],
  handles: DiceVisualHandles[],
  arenaWidth: number,
  arenaHeight: number,
  throwVec: ThrowVector,
  soundEngine: SoundEngine
): Promise<void> {
  cancelDiceRollAnimation();
  const token = ++activeDiceToken;

  const count = Math.min(values.length, handles.length);
  if (count === 0) return Promise.resolve();

  const dieSize = Math.max(32, Math.min(54, Math.min(arenaWidth, arenaHeight) * 0.24));
  const half = dieSize / 2;
  const pad = half + 8;

  // Compute safe landing zones near the center/right tray so dice don't overlap
  const centerY = arenaHeight * 0.5;
  const centerX = arenaWidth * 0.5;
  const restTargets =
    count === 1
      ? [{ x: centerX, y: centerY }]
      : [
          { x: centerX - dieSize * 0.82, y: centerY + (Math.random() - 0.5) * 16 },
          { x: centerX + dieSize * 0.82, y: centerY + (Math.random() - 0.5) * 16 },
        ];

  if (prefersReducedMotion()) {
    for (let i = 0; i < count; i++) {
      const face = FACE_TARGET_ANGLES[values[i]] ?? FACE_TARGET_ANGLES[1];
      const target = restTargets[i];
      const h = handles[i];
      h.wrapper.style.transform = `translate3d(${target.x - half}px, ${target.y - half}px, 0) scale(1)`;
      h.cube.style.transform = `rotateX(${face.rx}deg) rotateY(${face.ry}deg) rotateZ(0deg)`;
      h.shadow.style.transform = `translate3d(${target.x - half + 3}px, ${target.y - half + 4}px, 0) scale(1)`;
      h.shadow.style.opacity = '0.38';
    }
    soundEngine.playDiceBounce(0.6);
    return new Promise((resolve) => {
      activeDiceResolve = resolve;
      setTimeout(() => {
        if (token === activeDiceToken && activeDiceResolve === resolve) {
          activeDiceResolve = null;
          resolve();
        }
      }, 160);
    });
  }

  const originX = throwVec.originRatioX * arenaWidth;
  const originY = throwVec.originRatioY * arenaHeight;

  const dice: SimDie[] = [];
  for (let i = 0; i < count; i++) {
    const jitter = (Math.random() - 0.5) * REA_DICE_PHYSICS.THROW_ANGLE_SPREAD;
    const vel = rotateVec(throwVec.vx, throwVec.vy, jitter);
    const face = FACE_TARGET_ANGLES[values[i]] ?? FACE_TARGET_ANGLES[1];
    const spinsX = (Math.random() > 0.5 ? 1 : -1) * (2 + Math.floor(Math.random() * 2)) * 360;
    const spinsY = (Math.random() > 0.5 ? 1 : -1) * (2 + Math.floor(Math.random() * 2)) * 360;

    dice.push({
      x: Math.max(pad, Math.min(arenaWidth - pad, originX + (i === 0 ? -18 : 18))),
      y: Math.max(pad, Math.min(arenaHeight - pad, originY + (i === 0 ? -14 : 14))),
      z: 165 + Math.random() * 55,
      vx: vel.x * 0.65,
      vy: vel.y * 0.65,
      vz: -80 - Math.random() * 140,
      rx: face.rx - spinsX,
      ry: face.ry - spinsY,
      rz: (Math.random() - 0.5) * 180,
      targetRx: face.rx,
      targetRy: face.ry,
      targetRz: (Math.random() - 0.5) * 26,
      bounces: 0,
      settled: false,
    });
  }

  return new Promise((resolve) => {
    activeDiceResolve = resolve;
    let lastTime = performance.now();
    let lastSoundTime = 0;
    let elapsed = 0;
    const totalDuration = 720;

    const step = (now: number) => {
      if (token !== activeDiceToken) return;
      const dt = Math.min(0.033, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;
      elapsed += dt * 1000;
      const progress = Math.min(1, elapsed / totalDuration);

      // Physics integration using REA Cannon-derived constants
      const dampingFactor = Math.pow(1 - REA_DICE_PHYSICS.LINEAR_DAMPING, dt * 60);
      for (let i = 0; i < count; i++) {
        const d = dice[i];
        d.vz += REA_DICE_PHYSICS.GRAVITY_Z * 0.35 * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.z += d.vz * dt;

        d.vx *= dampingFactor;
        d.vy *= dampingFactor;

        // Gentle spring pull toward readable resting tray slot in last 45% of roll
        if (progress > 0.48) {
          const pull = (progress - 0.48) * 16 * dt;
          d.x += (restTargets[i].x - d.x) * Math.min(0.35, pull);
          d.y += (restTargets[i].y - d.y) * Math.min(0.35, pull);
        }

        // Floor collision (felt bounce with restitution = 0.5)
        if (d.z <= 0) {
          const impactSpeed = Math.abs(d.vz);
          d.z = 0;
          if (impactSpeed > 95 && d.bounces < 4) {
            d.vz = impactSpeed * REA_DICE_PHYSICS.RESTITUTION_FELT;
            d.bounces++;
            if (now - lastSoundTime > REA_DICE_PHYSICS.SOUND_COOLDOWN_MS) {
              const norm = Math.min(1, Math.max(0.15, impactSpeed / 1100));
              soundEngine.playDiceBounce(norm);
              lastSoundTime = now;
            }
          } else {
            d.vz = 0;
          }
        }

        // Rail / rim collisions
        if (d.x < pad) {
          d.x = pad;
          d.vx = Math.abs(d.vx) * REA_DICE_PHYSICS.RESTITUTION_RAIL;
        } else if (d.x > arenaWidth - pad) {
          d.x = arenaWidth - pad;
          d.vx = -Math.abs(d.vx) * REA_DICE_PHYSICS.RESTITUTION_RAIL;
        }
        if (d.y < pad) {
          d.y = pad;
          d.vy = Math.abs(d.vy) * REA_DICE_PHYSICS.RESTITUTION_RAIL;
        } else if (d.y > arenaHeight - pad) {
          d.y = arenaHeight - pad;
          d.vy = -Math.abs(d.vy) * REA_DICE_PHYSICS.RESTITUTION_RAIL;
        }
      }

      // Die-to-die elastic collision
      if (count === 2) {
        const d0 = dice[0];
        const d1 = dice[1];
        const dx = d1.x - d0.x;
        const dy = d1.y - d0.y;
        const dist = Math.hypot(dx, dy);
        const minDist = dieSize * 1.08;
        if (dist > 0.01 && dist < minDist && Math.abs(d0.z - d1.z) < dieSize) {
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = (minDist - dist) * 0.5;
          d0.x -= nx * overlap;
          d0.y -= ny * overlap;
          d1.x += nx * overlap;
          d1.y += ny * overlap;

          const relVx = d0.vx - d1.vx;
          const relVy = d0.vy - d1.vy;
          const impact = relVx * nx + relVy * ny;
          if (impact > 0) {
            const impulse = impact * REA_DICE_PHYSICS.RESTITUTION_DIE_DIE;
            d0.vx -= impulse * nx;
            d0.vy -= impulse * ny;
            d1.vx += impulse * nx;
            d1.vy += impulse * ny;
            if (impact > 120 && now - lastSoundTime > REA_DICE_PHYSICS.SOUND_COOLDOWN_MS) {
              soundEngine.playDiceClack(Math.min(1, impact / 900));
              lastSoundTime = now;
            }
          }
        }
      }

      // Smooth angular settle toward target CSPRNG face (cubic ease-out)
      const rotT = 1 - Math.pow(1 - progress, 3);

      for (let i = 0; i < count; i++) {
        const d = dice[i];
        const h = handles[i];
        const curRx = d.rx + (d.targetRx - d.rx) * rotT;
        const curRy = d.ry + (d.targetRy - d.ry) * rotT;
        const curRz = d.rz + (d.targetRz - d.rz) * rotT;

        const zScale = 1 + Math.min(0.42, d.z / 320);
        const shadowScale = 1 + Math.min(0.32, d.z / 420);
        const shadowOpacity = Math.max(0.14, 0.42 - d.z / 520);

        h.wrapper.style.transform = `translate3d(${(d.x - half).toFixed(2)}px, ${(d.y - half).toFixed(2)}px, 0) scale(${zScale.toFixed(3)})`;
        h.cube.style.transform = `rotateX(${curRx.toFixed(1)}deg) rotateY(${curRy.toFixed(1)}deg) rotateZ(${curRz.toFixed(1)}deg)`;
        h.shadow.style.transform = `translate3d(${(d.x - half + 3 + d.z * 0.08).toFixed(2)}px, ${(d.y - half + 4 + d.z * 0.1).toFixed(2)}px, 0) scale(${shadowScale.toFixed(3)})`;
        h.shadow.style.opacity = shadowOpacity.toFixed(2);
      }

      if (progress < 1) {
        activeDiceRaf = requestAnimationFrame(step);
      } else {
        activeDiceRaf = null;
        // Snap cleanly to final settled state
        for (let i = 0; i < count; i++) {
          const d = dice[i];
          const h = handles[i];
          const rest = restTargets[i];
          h.wrapper.style.transform = `translate3d(${(rest.x - half).toFixed(2)}px, ${(rest.y - half).toFixed(2)}px, 0) scale(1)`;
          h.cube.style.transform = `rotateX(${d.targetRx}deg) rotateY(${d.targetRy}deg) rotateZ(${d.targetRz.toFixed(1)}deg)`;
          h.shadow.style.transform = `translate3d(${(rest.x - half + 3).toFixed(2)}px, ${(rest.y - half + 4).toFixed(2)}px, 0) scale(1)`;
          h.shadow.style.opacity = '0.38';
        }
        if (activeDiceResolve === resolve) activeDiceResolve = null;
        resolve();
      }
    };

    activeDiceRaf = requestAnimationFrame(step);
  });
}

export interface CheckerFlightOptions {
  overlayEl: HTMLElement;
  trailCanvas: HTMLCanvasElement;
  boardRect: DOMRect;
  from: { x: number; y: number; diameter: number };
  to: { x: number; y: number; diameter: number };
  color: 'white' | 'black';
  isHit: boolean;
  durationMs?: number;
}

/**
 * GPU-accelerated parabolic checker flight (`translate3d` + `scale`) paired with
 * a `devicePixelRatio`-scaled Canvas Motion Trail (glowing arc + departure/arrival rings).
 */
export function animateCheckerWithTrail(opts: CheckerFlightOptions): Promise<void> {
  const { overlayEl, trailCanvas, boardRect, from, to, color, isHit } = opts;
  cancelCheckerAnimations(trailCanvas);
  const token = ++activeCheckerToken;
  const durationMs = prefersReducedMotion() ? 110 : (opts.durationMs ?? 320);

  // Sync canvas DPR to board container
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(boardRect.width));
  const h = Math.max(1, Math.round(boardRect.height));
  if (trailCanvas.width !== Math.round(w * dpr) || trailCanvas.height !== Math.round(h * dpr)) {
    trailCanvas.width = Math.round(w * dpr);
    trailCanvas.height = Math.round(h * dpr);
  }
  const ctx = trailCanvas.getContext('2d');

  if (prefersReducedMotion()) {
    if (ctx) {
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      const ringColor = isHit ? 'rgba(239, 68, 68, 0.85)' : 'rgba(250, 204, 21, 0.85)';
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(from.x, from.y, from.diameter * 0.55, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(to.x, to.y, to.diameter * 0.62, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    return new Promise((resolve) => {
      activeCheckerResolve = resolve;
      activeCheckerFadeTimer = window.setTimeout(() => {
        activeCheckerFadeTimer = null;
        if (token === activeCheckerToken) {
          if (ctx) ctx.clearRect(0, 0, trailCanvas.width, trailCanvas.height);
          if (activeCheckerResolve === resolve) activeCheckerResolve = null;
          resolve();
        }
      }, durationMs);
    });
  }

  const flyer = document.createElement('div');
  flyer.className = `checker checker--${color} checker--flying`;
  const d = from.diameter;
  flyer.style.width = `${d}px`;
  flyer.style.height = `${d}px`;
  flyer.style.transform = `translate3d(${from.x - d / 2}px, ${from.y - d / 2}px, 0)`;
  overlayEl.appendChild(flyer);
  activeCheckerFlyer = flyer;

  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const hopHeight = Math.min(54, Math.max(18, dist * 0.16));
  const trailPoints: Array<{ x: number; y: number }> = [];

  return new Promise((resolve) => {
    activeCheckerResolve = resolve;
    const start = performance.now();

    const frame = (now: number) => {
      if (token !== activeCheckerToken) return;
      const rawT = Math.min(1, (now - start) / durationMs);
      // Smooth cubic ease-in-out
      const t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;

      const curX = from.x + (to.x - from.x) * t;
      const arcLift = Math.sin(Math.PI * t) * hopHeight;
      const curY = from.y + (to.y - from.y) * t - arcLift;
      const curScale = 1 + Math.sin(Math.PI * t) * 0.22;

      flyer.style.transform = `translate3d(${(curX - d / 2).toFixed(2)}px, ${(curY - d / 2).toFixed(2)}px, 0) scale(${curScale.toFixed(3)})`;
      trailPoints.push({ x: curX, y: curY });
      if (trailPoints.length > 18) trailPoints.shift();

      if (ctx) {
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);

        // Departure pulse ring
        ctx.strokeStyle = `rgba(251, 191, 36, ${(1 - rawT) * 0.75})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(from.x, from.y, from.diameter * (0.48 + rawT * 0.25), 0, Math.PI * 2);
        ctx.stroke();

        // Luminous motion trail arc
        if (trailPoints.length > 1) {
          for (let i = 1; i < trailPoints.length; i++) {
            const alpha = (i / trailPoints.length) * (1 - rawT * 0.35) * 0.7;
            ctx.strokeStyle =
              color === 'white'
                ? `rgba(255, 243, 205, ${alpha})`
                : `rgba(245, 158, 11, ${alpha})`;
            ctx.lineWidth = Math.max(2, (i / trailPoints.length) * d * 0.42);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(trailPoints[i - 1].x, trailPoints[i - 1].y);
            ctx.lineTo(trailPoints[i].x, trailPoints[i].y);
            ctx.stroke();
          }
        }

        // Arrival target ring
        if (rawT > 0.35) {
          const arrivalAlpha = Math.sin(((rawT - 0.35) / 0.65) * Math.PI);
          ctx.strokeStyle = isHit
            ? `rgba(239, 68, 68, ${arrivalAlpha * 0.9})`
            : `rgba(74, 222, 128, ${arrivalAlpha * 0.85})`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(to.x, to.y, to.diameter * (0.52 + (1 - rawT) * 0.22), 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.restore();
      }

      if (rawT < 1) {
        activeCheckerRaf = requestAnimationFrame(frame);
      } else {
        activeCheckerRaf = null;
        flyer.remove();
        if (activeCheckerFlyer === flyer) activeCheckerFlyer = null;
        // Resolve immediately on landing so the board checker appears seamlessly with zero gap
        if (activeCheckerResolve === resolve) activeCheckerResolve = null;
        resolve();
        // Fade trail cleanly after 90ms unless a new animation started
        activeCheckerFadeTimer = window.setTimeout(() => {
          activeCheckerFadeTimer = null;
          if (token === activeCheckerToken && ctx) {
            ctx.clearRect(0, 0, trailCanvas.width, trailCanvas.height);
          }
        }, 90);
      }
    };

    activeCheckerRaf = requestAnimationFrame(frame);
  });
}

export interface SwipeTrackerOptions {
  element: HTMLElement;
  shouldAcceptStart: (target: EventTarget | null) => boolean;
  onThrow: (vec: ThrowVector) => void;
}

/**
 * Unified PointerEvent listener supporting mobile touch swipe/flick,
 * desktop mouse drag/flick, and quick tap/click dice rolling.
 */
export function attachThrowGesture(opts: SwipeTrackerOptions): () => void {
  const { element, shouldAcceptStart, onThrow } = opts;
  let activePointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let startTime = 0;

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (!shouldAcceptStart(e.target)) return;
    activePointerId = e.pointerId;
    try {
      element.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer
    }
    const rect = element.getBoundingClientRect();
    startX = e.clientX - rect.left;
    startY = e.clientY - rect.top;
    startTime = performance.now();
  };

  const onUp = (e: PointerEvent) => {
    if (activePointerId !== e.pointerId) return;
    activePointerId = null;
    const rect = element.getBoundingClientRect();
    const endX = e.clientX - rect.left;
    const endY = e.clientY - rect.top;
    const dt = performance.now() - startTime;
    const vec = buildFlickThrowVector(
      endX - startX,
      endY - startY,
      dt,
      startX,
      startY,
      rect.width,
      rect.height
    );
    onThrow(vec);
  };

  const onCancel = (e: PointerEvent) => {
    if (activePointerId === e.pointerId) activePointerId = null;
  };

  element.addEventListener('pointerdown', onDown);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);

  return () => {
    element.removeEventListener('pointerdown', onDown);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
  };
}
