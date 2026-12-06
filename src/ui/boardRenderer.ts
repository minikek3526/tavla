import { getCheckerCount } from '../engine/board';
import type {
  BoardState,
  ComboTarget,
  MoveDestination,
  MoveOrigin,
  Player,
} from '../engine/types';
import type { DiceVisualHandles } from './animationPhysics';

// Visual layout rows in standard Turkish Tavla orientation:
// Top row (left -> right): 12..17 | BAR | 18..23 | Black Bear-Off
// Bottom row (left -> right): 11..6 | BAR | 5..0 | White Bear-Off
const TOP_LEFT_POINTS = [12, 13, 14, 15, 16, 17];
const TOP_RIGHT_POINTS = [18, 19, 20, 21, 22, 23];
const BOTTOM_LEFT_POINTS = [11, 10, 9, 8, 7, 6];
const BOTTOM_RIGHT_POINTS = [5, 4, 3, 2, 1, 0];

export interface BoardInteractionCallbacks {
  onPointPointerDown: (pointIndex: number) => void;
  onPointDoubleClick: (pointIndex: number) => void;
  onPointHoverEnter: (pointIndex: number) => void;
  onPointHoverLeave: () => void;
  onBarPointerDown: () => void;
  onBarDoubleClick: () => void;
  onBarHoverEnter: () => void;
  onBarHoverLeave: () => void;
  onBearOffPointerDown: () => void;
}

export interface RenderHighlightState {
  selectableOrigins: Set<MoveOrigin>;
  selectedOrigin: MoveOrigin | null;
  activeTargets: ComboTarget[];
  hoverTargets: ComboTarget[];
  showRollHint: boolean;
}

export class BoardRenderer {
  public readonly boardEl: HTMLElement;
  public readonly overlayEl: HTMLElement;
  public readonly trailCanvas: HTMLCanvasElement;
  public readonly diceArenaEl: HTMLElement;
  private pointEls = new Map<number, HTMLElement>();
  private whiteBarSlotEl!: HTMLElement;
  private blackBarSlotEl!: HTMLElement;
  private whiteOffSlotEl!: HTMLElement;
  private blackOffSlotEl!: HTMLElement;
  private diceHandles: DiceVisualHandles[] = [];
  private diceTrayEl!: HTMLElement;
  private doublesBadgeEl!: HTMLElement;
  private callbacks: BoardInteractionCallbacks;

  constructor(rootEl: HTMLElement, callbacks: BoardInteractionCallbacks) {
    this.callbacks = callbacks;
    this.boardEl = rootEl;
    this.boardEl.className = 'tavla-board';
    this.boardEl.innerHTML = '';

    // Left wing (outer board)
    const leftWing = this.createWing('left', TOP_LEFT_POINTS, BOTTOM_LEFT_POINTS);
    // Center bar
    const barEl = this.createBar();
    // Right wing (home boards)
    const rightWing = this.createWing('right', TOP_RIGHT_POINTS, BOTTOM_RIGHT_POINTS);
    // Far-right bear-off column
    const bearOffCol = this.createBearOffColumn();

    this.boardEl.append(leftWing, barEl, rightWing, bearOffCol);

    // Trail Canvas + GPU flying checker overlay
    this.trailCanvas = document.createElement('canvas');
    this.trailCanvas.className = 'motion-trail-canvas';
    this.trailCanvas.setAttribute('aria-hidden', 'true');

    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'flying-overlay';
    this.overlayEl.setAttribute('aria-hidden', 'true');

    // Dice rolling arena over board center
    this.diceArenaEl = document.createElement('div');
    this.diceArenaEl.className = 'dice-arena';
    this.diceTrayEl = document.createElement('div');
    this.diceTrayEl.className = 'dice-tray';
    this.diceArenaEl.appendChild(this.diceTrayEl);

    this.diceHandles = [this.createDieVisual(0), this.createDieVisual(1)];
    for (const h of this.diceHandles) {
      this.diceTrayEl.append(h.shadow, h.wrapper);
    }
    this.doublesBadgeEl = document.createElement('span');
    this.doublesBadgeEl.className = 'doubles-badge';
    this.doublesBadgeEl.hidden = true;
    this.diceTrayEl.appendChild(this.doublesBadgeEl);

    this.boardEl.append(this.trailCanvas, this.overlayEl, this.diceArenaEl);
  }

  private createWing(
    side: 'left' | 'right',
    topIndices: number[],
    bottomIndices: number[]
  ): HTMLElement {
    const wing = document.createElement('div');
    wing.className = `board-wing board-wing--${side}`;

    const topRow = document.createElement('div');
    topRow.className = 'quadrant-row quadrant-row--top';
    for (const idx of topIndices) {
      const pt = this.createPointElement(idx, 'top');
      topRow.appendChild(pt);
    }

    const bottomRow = document.createElement('div');
    bottomRow.className = 'quadrant-row quadrant-row--bottom';
    for (const idx of bottomIndices) {
      const pt = this.createPointElement(idx, 'bottom');
      bottomRow.appendChild(pt);
    }

    wing.append(topRow, bottomRow);
    return wing;
  }

  private createPointElement(index: number, row: 'top' | 'bottom'): HTMLElement {
    const pt = document.createElement('div');
    const isEven = index % 2 === 0;
    pt.className = `point point--${row} ${isEven ? 'point--dark' : 'point--light'}`;
    pt.dataset.pointIndex = String(index);
    pt.setAttribute('role', 'button');
    pt.setAttribute('tabindex', '-1');
    pt.setAttribute('aria-label', `${index + 1}. Hane`);

    const triangle = document.createElement('div');
    triangle.className = 'point-triangle';
    triangle.setAttribute('aria-hidden', 'true');

    const numLabel = document.createElement('span');
    numLabel.className = 'point-number';
    numLabel.textContent = String(index + 1);
    numLabel.setAttribute('aria-hidden', 'true');

    const stack = document.createElement('div');
    stack.className = 'checker-stack';

    const badge = document.createElement('span');
    badge.className = 'target-badge';
    badge.hidden = true;

    pt.append(triangle, numLabel, stack, badge);

    pt.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      this.callbacks.onPointPointerDown(index);
    });
    pt.addEventListener('dblclick', () => {
      this.callbacks.onPointDoubleClick(index);
    });
    pt.addEventListener('pointerenter', () => {
      this.callbacks.onPointHoverEnter(index);
    });
    pt.addEventListener('pointerleave', () => {
      this.callbacks.onPointHoverLeave();
    });

    this.pointEls.set(index, pt);
    return pt;
  }

  private createBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'board-bar';

    const blackSlot = document.createElement('div');
    blackSlot.className = 'bar-slot bar-slot--black';
    blackSlot.setAttribute('aria-label', 'Siyah Kırık Pullar');

    const hingeTop = document.createElement('div');
    hingeTop.className = 'brass-hinge';
    const hingeBot = document.createElement('div');
    hingeBot.className = 'brass-hinge';

    const whiteSlot = document.createElement('div');
    whiteSlot.className = 'bar-slot bar-slot--white';
    whiteSlot.setAttribute('role', 'button');
    whiteSlot.setAttribute('tabindex', '-1');
    whiteSlot.setAttribute('aria-label', 'Kırık Pulunuz');

    whiteSlot.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      this.callbacks.onBarPointerDown();
    });
    whiteSlot.addEventListener('dblclick', () => {
      this.callbacks.onBarDoubleClick();
    });
    whiteSlot.addEventListener('pointerenter', () => {
      this.callbacks.onBarHoverEnter();
    });
    whiteSlot.addEventListener('pointerleave', () => {
      this.callbacks.onBarHoverLeave();
    });

    this.blackBarSlotEl = blackSlot;
    this.whiteBarSlotEl = whiteSlot;

    bar.append(hingeTop, blackSlot, whiteSlot, hingeBot);
    return bar;
  }

  private createBearOffColumn(): HTMLElement {
    const col = document.createElement('div');
    col.className = 'bearoff-column';

    const blackTray = document.createElement('div');
    blackTray.className = 'bearoff-tray bearoff-tray--black';
    blackTray.setAttribute('aria-label', 'Siyah Toplanan Pullar');

    const whiteTray = document.createElement('div');
    whiteTray.className = 'bearoff-tray bearoff-tray--white';
    whiteTray.setAttribute('role', 'button');
    whiteTray.setAttribute('tabindex', '-1');
    whiteTray.setAttribute('aria-label', 'Pul Toplama Haznesi');

    whiteTray.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      this.callbacks.onBearOffPointerDown();
    });

    this.blackOffSlotEl = blackTray;
    this.whiteOffSlotEl = whiteTray;

    col.append(blackTray, whiteTray);
    return col;
  }

  private createDieVisual(index: number): DiceVisualHandles {
    const shadow = document.createElement('div');
    shadow.className = 'die-shadow';
    shadow.dataset.dieIndex = String(index);

    const wrapper = document.createElement('div');
    wrapper.className = 'die-wrapper';
    wrapper.dataset.dieIndex = String(index);

    const cube = document.createElement('div');
    cube.className = 'die-cube';

    for (let face = 1; face <= 6; face++) {
      const faceEl = document.createElement('div');
      faceEl.className = `die-face die-face--${face}`;
      const pipGrid = document.createElement('div');
      pipGrid.className = `pip-grid pip-grid--${face}`;
      for (let p = 0; p < face; p++) {
        const pip = document.createElement('span');
        pip.className = 'die-pip';
        pipGrid.appendChild(pip);
      }
      faceEl.appendChild(pipGrid);
      cube.appendChild(faceEl);
    }

    wrapper.appendChild(cube);
    return { wrapper, cube, shadow };
  }

  public getDiceHandles(): DiceVisualHandles[] {
    return this.diceHandles;
  }

  public getDiceArenaBounds(): { width: number; height: number } {
    const rect = this.diceTrayEl.getBoundingClientRect();
    return {
      width: Math.max(160, rect.width),
      height: Math.max(100, rect.height),
    };
  }

  /**
   * Renders static settled dice (used on state restore, remaining dice dim, or opening roll).
   */
  public renderDiceState(
    dice: [number, number] | null,
    remainingDice: number[],
    owner: Player | 'opening',
    openingValues?: { white: number | null; black: number | null }
  ): void {
    const bounds = this.getDiceArenaBounds();
    const dieSize = Math.max(32, Math.min(54, Math.min(bounds.width, bounds.height) * 0.24));
    const half = dieSize / 2;

    this.diceTrayEl.style.setProperty('--die-size', `${dieSize}px`);

    if (openingValues && (openingValues.white !== null || openingValues.black !== null)) {
      this.doublesBadgeEl.hidden = true;
      const vals = [openingValues.white ?? 1, openingValues.black ?? 1];
      const positions = [
        { x: bounds.width * 0.34, y: bounds.height * 0.5 },
        { x: bounds.width * 0.66, y: bounds.height * 0.5 },
      ];
      vals.forEach((v, i) => {
        const h = this.diceHandles[i];
        const show = i === 0 ? openingValues.white !== null : openingValues.black !== null;
        h.wrapper.hidden = !show;
        h.shadow.hidden = !show;
        h.wrapper.classList.toggle('die-wrapper--black', i === 1);
        h.wrapper.classList.remove('die-wrapper--used');
        if (show) {
          this.snapDieToFace(h, v, positions[i].x - half, positions[i].y - half);
        }
      });
      return;
    }

    if (!dice) {
      this.doublesBadgeEl.hidden = true;
      for (const h of this.diceHandles) {
        h.wrapper.hidden = true;
        h.shadow.hidden = true;
      }
      return;
    }

    // Track which of the 2 dice are still unused
    const remCopy = remainingDice.slice();
    const isUsedFlags: boolean[] = [false, false];
    if (dice[0] === dice[1]) {
      isUsedFlags[0] = remCopy.length === 0;
      isUsedFlags[1] = remCopy.length <= 2;
      this.doublesBadgeEl.hidden = false;
      this.doublesBadgeEl.textContent = remCopy.length > 0 ? `×${remCopy.length}` : '✓';
    } else {
      this.doublesBadgeEl.hidden = true;
      for (let i = 0; i < 2; i++) {
        const idx = remCopy.indexOf(dice[i]);
        if (idx !== -1) {
          remCopy.splice(idx, 1);
          isUsedFlags[i] = false;
        } else {
          isUsedFlags[i] = true;
        }
      }
    }

    const positions = [
      { x: bounds.width * 0.5 - dieSize * 0.82, y: bounds.height * 0.5 },
      { x: bounds.width * 0.5 + dieSize * 0.82, y: bounds.height * 0.5 },
    ];

    for (let i = 0; i < 2; i++) {
      const h = this.diceHandles[i];
      h.wrapper.hidden = false;
      h.shadow.hidden = false;
      h.wrapper.classList.toggle('die-wrapper--black', owner === 'black');
      h.wrapper.classList.toggle('die-wrapper--used', isUsedFlags[i]);
      this.snapDieToFace(h, dice[i], positions[i].x - half, positions[i].y - half);
    }
  }

  public prepareDiceForRoll(count: 1 | 2, owner: Player | 'opening'): void {
    this.doublesBadgeEl.hidden = true;
    const bounds = this.getDiceArenaBounds();
    const dieSize = Math.max(32, Math.min(54, Math.min(bounds.width, bounds.height) * 0.24));
    this.diceTrayEl.style.setProperty('--die-size', `${dieSize}px`);

    for (let i = 0; i < 2; i++) {
      const h = this.diceHandles[i];
      const visible = i < count;
      h.wrapper.hidden = !visible;
      h.shadow.hidden = !visible;
      h.wrapper.classList.remove('die-wrapper--used');
      if (owner === 'opening') {
        h.wrapper.classList.toggle('die-wrapper--black', i === 1);
      } else {
        h.wrapper.classList.toggle('die-wrapper--black', owner === 'black');
      }
    }
  }

  private snapDieToFace(h: DiceVisualHandles, value: number, x: number, y: number): void {
    const angles: Record<number, { rx: number; ry: number }> = {
      1: { rx: 0, ry: 0 },
      2: { rx: 0, ry: -90 },
      3: { rx: -90, ry: 0 },
      4: { rx: 90, ry: 0 },
      5: { rx: 0, ry: 90 },
      6: { rx: 0, ry: 180 },
    };
    const a = angles[value] ?? angles[1];
    h.wrapper.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(1)`;
    h.cube.style.transform = `rotateX(${a.rx}deg) rotateY(${a.ry}deg) rotateZ(0deg)`;
    h.shadow.style.transform = `translate3d(${(x + 3).toFixed(1)}px, ${(y + 4).toFixed(1)}px, 0) scale(1)`;
    h.shadow.style.opacity = '0.36';
  }

  /**
   * Renders the full board state, checker stacks, highlights, hover previews, and combo badges.
   */
  public render(board: BoardState, highlights: RenderHighlightState): void {
    const activeMap = new Map<string, ComboTarget>();
    for (const t of highlights.activeTargets) {
      activeMap.set(String(t.to), t);
    }
    const hoverSet = new Set<string>(highlights.hoverTargets.map((t) => String(t.to)));

    this.boardEl.classList.toggle('tavla-board--roll-ready', highlights.showRollHint);

    // 1. Render 24 points
    for (let i = 0; i < 24; i++) {
      const pt = this.pointEls.get(i);
      if (!pt) continue;

      const whiteCount = getCheckerCount(board, i, 'white');
      const blackCount = getCheckerCount(board, i, 'black');
      const count = whiteCount > 0 ? whiteCount : blackCount;
      const color: Player | null = whiteCount > 0 ? 'white' : blackCount > 0 ? 'black' : null;

      const stack = pt.querySelector('.checker-stack') as HTMLElement;
      stack.innerHTML = '';

      const isOriginSelectable = highlights.selectableOrigins.has(i);
      const isSelected = highlights.selectedOrigin === i;
      const visibleCount = Math.min(5, count);

      if (color) {
        for (let c = 0; c < visibleCount; c++) {
          const checker = document.createElement('div');
          checker.className = `checker checker--${color}`;
          const isTop = c === visibleCount - 1;
          if (isTop && color === 'white') {
            if (isSelected) checker.classList.add('checker--selected');
            else if (isOriginSelectable) checker.classList.add('checker--selectable');
          }
          if (isTop && count > 5) {
            const countBadge = document.createElement('span');
            countBadge.className = 'stack-count-badge';
            countBadge.textContent = `×${count}`;
            checker.appendChild(countBadge);
          }
          stack.appendChild(checker);
        }
      }

      const activeTarget = activeMap.get(String(i));
      const isHoverTarget = !activeTarget && hoverSet.has(String(i));

      pt.classList.toggle('point--selected-origin', isSelected);
      pt.classList.toggle('point--selectable-origin', isOriginSelectable && !isSelected);
      pt.classList.toggle('point--target', Boolean(activeTarget));
      pt.classList.toggle('point--target-hit', Boolean(activeTarget?.hasHit));
      pt.classList.toggle('point--hover-target', isHoverTarget);

      const badge = pt.querySelector('.target-badge') as HTMLElement;
      if (activeTarget) {
        badge.hidden = false;
        badge.textContent = formatDiceBadge(activeTarget.totalDice);
      } else {
        badge.hidden = true;
      }
    }

    // 2. Render Bar
    this.renderBarSlot(
      this.whiteBarSlotEl,
      board.bar.white,
      'white',
      highlights.selectableOrigins.has('bar'),
      highlights.selectedOrigin === 'bar'
    );
    this.renderBarSlot(this.blackBarSlotEl, board.bar.black, 'black', false, false);

    // 3. Render Bear-off Trays
    const offTarget = activeMap.get('off');
    const offHover = !offTarget && hoverSet.has('off');
    this.renderBearOffSlot(
      this.whiteOffSlotEl,
      board.borneOff.white,
      'white',
      Boolean(offTarget),
      offHover,
      offTarget ? formatDiceBadge(offTarget.totalDice) : ''
    );
    this.renderBearOffSlot(this.blackOffSlotEl, board.borneOff.black, 'black', false, false, '');
  }

  private renderBarSlot(
    slotEl: HTMLElement,
    count: number,
    color: Player,
    isSelectable: boolean,
    isSelected: boolean
  ): void {
    slotEl.innerHTML = '';
    slotEl.classList.toggle('bar-slot--has-checkers', count > 0);
    slotEl.classList.toggle('bar-slot--selected', isSelected);
    slotEl.classList.toggle('bar-slot--selectable', isSelectable && !isSelected);

    const visible = Math.min(4, count);
    for (let i = 0; i < visible; i++) {
      const ch = document.createElement('div');
      ch.className = `checker checker--${color} checker--bar`;
      const isTop = i === visible - 1;
      if (isTop && color === 'white') {
        if (isSelected) ch.classList.add('checker--selected');
        else if (isSelectable) ch.classList.add('checker--selectable');
      }
      if (isTop && count > 1) {
        const badge = document.createElement('span');
        badge.className = 'stack-count-badge';
        badge.textContent = `×${count}`;
        ch.appendChild(badge);
      }
      slotEl.appendChild(ch);
    }
  }

  private renderBearOffSlot(
    trayEl: HTMLElement,
    count: number,
    color: Player,
    isTarget: boolean,
    isHover: boolean,
    badgeText: string
  ): void {
    trayEl.innerHTML = '';
    trayEl.classList.toggle('bearoff-tray--target', isTarget);
    trayEl.classList.toggle('bearoff-tray--hover-target', isHover);

    const label = document.createElement('span');
    label.className = 'bearoff-count';
    label.textContent = `${count}/15`;
    trayEl.appendChild(label);

    const chipsWrap = document.createElement('div');
    chipsWrap.className = 'bearoff-chips';
    for (let i = 0; i < count; i++) {
      const chip = document.createElement('div');
      chip.className = `bearoff-chip bearoff-chip--${color}`;
      chipsWrap.appendChild(chip);
    }
    trayEl.appendChild(chipsWrap);

    if (isTarget) {
      const badge = document.createElement('span');
      badge.className = 'target-badge target-badge--off';
      badge.textContent = badgeText || 'TOPLA';
      trayEl.appendChild(badge);
    }
  }

  /**
   * Computes center coordinates relative to `boardEl` for any origin or destination,
   * used by the Motion Trail & GPU flying checker animator.
   */
  public getLocationAnchor(
    loc: MoveOrigin | MoveDestination,
    player: Player
  ): { x: number; y: number; diameter: number } {
    const boardRect = this.boardEl.getBoundingClientRect();

    if (loc === 'bar') {
      const slot = player === 'white' ? this.whiteBarSlotEl : this.blackBarSlotEl;
      const r = slot.getBoundingClientRect();
      return {
        x: r.left - boardRect.left + r.width / 2,
        y: r.top - boardRect.top + r.height / 2,
        diameter: Math.max(22, Math.min(44, r.width * 0.78)),
      };
    }

    if (loc === 'off') {
      const tray = player === 'white' ? this.whiteOffSlotEl : this.blackOffSlotEl;
      const r = tray.getBoundingClientRect();
      return {
        x: r.left - boardRect.left + r.width / 2,
        y: r.top - boardRect.top + r.height / 2,
        diameter: Math.max(22, Math.min(40, r.width * 0.75)),
      };
    }

    const pt = this.pointEls.get(loc);
    if (!pt) {
      return { x: boardRect.width / 2, y: boardRect.height / 2, diameter: 32 };
    }
    const r = pt.getBoundingClientRect();
    const stack = pt.querySelector('.checker-stack') as HTMLElement;
    const checkers = stack.querySelectorAll('.checker');
    const diameter = Math.max(22, Math.min(44, r.width * 0.82));

    if (checkers.length > 0) {
      const topRect = checkers[checkers.length - 1].getBoundingClientRect();
      return {
        x: topRect.left - boardRect.left + topRect.width / 2,
        y: topRect.top - boardRect.top + topRect.height / 2,
        diameter: topRect.width || diameter,
      };
    }

    const isTop = loc >= 12;
    return {
      x: r.left - boardRect.left + r.width / 2,
      y: r.top - boardRect.top + (isTop ? diameter * 0.65 : r.height - diameter * 0.65),
      diameter,
    };
  }
}

function formatDiceBadge(dice: number[]): string {
  if (dice.length === 0) return '';
  if (dice.length === 1) return String(dice[0]);
  const allSame = dice.every((d) => d === dice[0]);
  if (allSame) return `${dice[0]}×${dice.length}`;
  return dice.join('+');
}
