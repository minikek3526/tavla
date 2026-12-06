import { SoundEngine } from '../audio/soundEngine';
import { chooseBestTurnSequence } from '../engine/ai';
import type { AIWorkerRequest, AIWorkerResponse } from '../engine/ai.worker';
import {
  applySingleMove,
  checkWinner,
  cloneBoard,
  createInitialBoard,
  getPipCount,
} from '../engine/board';
import {
  expandDice,
  getLegalNextSingleMoves,
  getReachableTargetsForSource,
  getSelectableOrigins,
  getTurnConstraints,
} from '../engine/moveGenerator';
import { rollDicePair, rollOpeningDice } from '../engine/rng';
import type {
  BoardState,
  ComboTarget,
  Difficulty,
  GameSettings,
  MatchStats,
  MoveOrigin,
  Player,
  SingleMove,
  TurnMoveSequence,
  TurnPhase,
  WinResult,
} from '../engine/types';
import {
  DEFAULT_SETTINGS,
  DEFAULT_STATS,
  loadPersistedState,
  savePersistedState,
} from '../storage/stateManager';
import {
  type ThrowVector,
  animateCheckerWithTrail,
  animatePhysicsDiceRoll,
  attachThrowGesture,
  buildClickThrowVector,
  cancelCheckerAnimations,
  cancelDiceRollAnimation,
} from './animationPhysics';
import { BoardRenderer } from './boardRenderer';

interface UndoSnapshot {
  board: BoardState;
  remainingDice: number[];
}

export interface UIElements {
  boardRoot: HTMLElement;
  statusBanner: HTMLElement;
  playerScoreEl: HTMLElement;
  aiScoreEl: HTMLElement;
  matchTargetEl: HTMLElement;
  playerPipEl: HTMLElement;
  aiPipEl: HTMLElement;
  handLabelEl: HTMLElement;
  rollBtn: HTMLButtonElement;
  undoBtn: HTMLButtonElement;
  confirmBtn: HTMLButtonElement;
  difficultySelect: HTMLSelectElement;
  settingsBtn: HTMLButtonElement;
  newMatchBtn: HTMLButtonElement;
  rulesBtn: HTMLButtonElement;
  settingsDialog: HTMLDialogElement;
  resultDialog: HTMLDialogElement;
  rulesDialog: HTMLDialogElement;
  soundToggle: HTMLInputElement;
  hapticsToggle: HTMLInputElement;
  autoEndToggle: HTMLInputElement;
  matchTargetSelect: HTMLSelectElement;
  statsSummaryEl: HTMLElement;
  resetStatsBtn: HTMLButtonElement;
  resultTitleEl: HTMLElement;
  resultBodyEl: HTMLElement;
  nextHandBtn: HTMLButtonElement;
  newMatchFromResultBtn: HTMLButtonElement;
}

export class GameController {
  private ui: UIElements;
  private renderer: BoardRenderer;
  private sound = new SoundEngine();

  private board: BoardState = createInitialBoard();
  private phase: TurnPhase = 'OPENING_ROLL';
  private currentTurn: Player = 'white';
  private dice: [number, number] | null = null;
  private remainingDice: number[] = [];
  private score = { white: 0, black: 0 };
  private handNumber = 1;
  private previousHandWinner: Player | null = null;
  private difficulty: Difficulty = 'medium';
  private settings: GameSettings = { ...DEFAULT_SETTINGS };
  private stats: MatchStats = { ...DEFAULT_STATS };

  private selectedOrigin: MoveOrigin | null = null;
  private activeTargets: ComboTarget[] = [];
  private hoverTargets: ComboTarget[] = [];
  private undoStack: UndoSnapshot[] = [];
  private autoEndTimer: number | null = null;
  private sessionToken = 0;

  private worker: Worker | null = null;
  private workerReqId = 0;
  private pendingWorkerResolvers = new Map<number, (seq: TurnMoveSequence | null) => void>();

  constructor(ui: UIElements) {
    this.ui = ui;

    this.renderer = new BoardRenderer(ui.boardRoot, {
      onPointPointerDown: (idx) => this.handleOriginOrTargetClick(idx),
      onPointDoubleClick: (idx) => this.handleOriginDoubleClick(idx),
      onPointHoverEnter: (idx) => this.handleOriginHover(idx),
      onPointHoverLeave: () => this.clearHoverPreview(),
      onBarPointerDown: () => this.handleOriginOrTargetClick('bar'),
      onBarDoubleClick: () => this.handleOriginDoubleClick('bar'),
      onBarHoverEnter: () => this.handleOriginHover('bar'),
      onBarHoverLeave: () => this.clearHoverPreview(),
      onBearOffPointerDown: () => this.handleBearOffClick(),
    });

    this.initWorker();
    this.restoreOrInitState();
    this.bindUIEvents();
    this.setupDialogFallbacks();
    this.syncSettingsToUI();
    if (this.phase === 'PLAYER_MOVING') {
      this.autoSelectBarIfNeeded();
    }
    this.renderAll();

    // Resume interrupted AI turn, Gele transition, or roll state on page reload
    if (this.phase === 'AI_THINKING' || this.phase === 'AI_ANIMATING') {
      void this.resumeOrRunAITurn();
    } else if (this.phase === 'NO_MOVES_GELE') {
      void this.resumeGeleTransition();
    } else if (this.phase === 'DICE_ANIMATING') {
      if (this.currentTurn === 'black') {
        void this.startAITurn();
      } else {
        this.phase = this.handNumber === 1 && !this.dice ? 'OPENING_ROLL' : 'IDLE_WAIT_ROLL';
        this.persist();
        this.renderAll();
      }
    } else if (this.phase === 'TURN_CONFIRM' && this.settings.autoEndTurn) {
      this.scheduleAutoConfirm();
    }
  }

  private initWorker(): void {
    if (typeof Worker === 'undefined') return;
    try {
      this.worker = new Worker(new URL('../engine/ai.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.addEventListener('message', (e: MessageEvent<AIWorkerResponse>) => {
        const resolver = this.pendingWorkerResolvers.get(e.data.id);
        if (resolver) {
          this.pendingWorkerResolvers.delete(e.data.id);
          resolver(e.data.sequence);
        }
      });
      this.worker.addEventListener('error', () => {
        // Fallback to synchronous if worker crashes
        for (const [id, resolver] of this.pendingWorkerResolvers) {
          this.pendingWorkerResolvers.delete(id);
          resolver(null);
        }
        this.worker?.terminate();
        this.worker = null;
      });
    } catch {
      this.worker = null;
    }
  }

  private runAIInWorker(
    board: BoardState,
    player: Player,
    dice: [number, number],
    difficulty: Difficulty
  ): Promise<TurnMoveSequence | null> {
    if (!this.worker) {
      return Promise.resolve(chooseBestTurnSequence(board, player, dice, difficulty));
    }
    const id = ++this.workerReqId;
    return new Promise((resolve) => {
      this.pendingWorkerResolvers.set(id, resolve);
      const req: AIWorkerRequest = { id, board, player, dice, difficulty };
      this.worker!.postMessage(req);
    });
  }

  private restoreOrInitState(): void {
    const saved = loadPersistedState();
    if (!saved) {
      this.startFreshMatch(false);
      return;
    }

    this.board = saved.board;
    this.phase = saved.phase;
    this.currentTurn = saved.currentTurn;
    this.dice = saved.dice;
    this.remainingDice = saved.remainingDice;
    this.score = saved.score;
    this.handNumber = saved.handNumber;
    this.previousHandWinner = saved.previousHandWinner;
    this.difficulty = saved.difficulty;
    this.settings = saved.settings;
    this.stats = saved.stats;

    this.sound.soundEnabled = this.settings.soundEnabled;
    this.sound.hapticsEnabled = this.settings.hapticsEnabled;

    if (this.phase === 'GAME_OVER') {
      // If page reloaded on GAME_OVER, start next hand cleanly
      const matchFinished =
        this.score.white >= this.settings.matchTarget ||
        this.score.black >= this.settings.matchTarget;
      if (matchFinished) {
        this.startFreshMatch(false);
      } else {
        this.startNextHand();
      }
    }
  }

  private persist(): void {
    savePersistedState({
      board: this.board,
      phase: this.phase,
      currentTurn: this.currentTurn,
      dice: this.dice,
      remainingDice: this.remainingDice,
      score: this.score,
      handNumber: this.handNumber,
      previousHandWinner: this.previousHandWinner,
      difficulty: this.difficulty,
      settings: this.settings,
      stats: this.stats,
    });
  }

  private bindUIEvents(): void {
    const unlockSound = () => this.sound.unlock();
    window.addEventListener('pointerdown', unlockSound, { once: true });
    window.addEventListener('keydown', unlockSound, { once: true });

    // Unified PointerEvent swipe/flick + tap on board to roll dice
    attachThrowGesture({
      element: this.renderer.boardEl,
      shouldAcceptStart: (target) => {
        if (this.phase !== 'IDLE_WAIT_ROLL' && this.phase !== 'OPENING_ROLL') return false;
        const el = target as HTMLElement | null;
        if (el?.closest('button, select, dialog')) return false;
        return true;
      },
      onThrow: (vec) => {
        if (this.phase === 'OPENING_ROLL') {
          void this.performOpeningRoll(vec);
        } else if (this.phase === 'IDLE_WAIT_ROLL') {
          void this.performPlayerRoll(vec);
        }
      },
    });

    this.ui.rollBtn.addEventListener('click', () => {
      this.sound.unlock();
      const bounds = this.renderer.getDiceArenaBounds();
      const vec = buildClickThrowVector(bounds.width, bounds.height);
      if (this.phase === 'OPENING_ROLL') {
        void this.performOpeningRoll(vec);
      } else if (this.phase === 'IDLE_WAIT_ROLL') {
        void this.performPlayerRoll(vec);
      }
    });

    this.ui.undoBtn.addEventListener('click', () => {
      this.sound.unlock();
      this.performUndo();
    });

    this.ui.confirmBtn.addEventListener('click', () => {
      this.sound.unlock();
      this.confirmPlayerTurn();
    });

    this.ui.difficultySelect.addEventListener('change', () => {
      this.difficulty = this.ui.difficultySelect.value as Difficulty;
      this.persist();
    });

    this.ui.settingsBtn.addEventListener('click', () => {
      this.renderStatsSummary();
      this.ui.settingsDialog.showModal();
    });

    this.ui.rulesBtn.addEventListener('click', () => {
      this.ui.rulesDialog.showModal();
    });

    this.ui.newMatchBtn.addEventListener('click', () => {
      this.startFreshMatch(true);
    });

    this.ui.soundToggle.addEventListener('change', () => {
      this.settings.soundEnabled = this.ui.soundToggle.checked;
      this.sound.soundEnabled = this.settings.soundEnabled;
      this.persist();
    });

    this.ui.hapticsToggle.addEventListener('change', () => {
      this.settings.hapticsEnabled = this.ui.hapticsToggle.checked;
      this.sound.hapticsEnabled = this.settings.hapticsEnabled;
      this.persist();
    });

    this.ui.autoEndToggle.addEventListener('change', () => {
      this.settings.autoEndTurn = this.ui.autoEndToggle.checked;
      this.persist();
      if (this.phase === 'TURN_CONFIRM' && this.settings.autoEndTurn) {
        this.scheduleAutoConfirm();
      }
    });

    this.ui.matchTargetSelect.addEventListener('change', () => {
      const val = Number(this.ui.matchTargetSelect.value);
      if (val === 1 || val === 3 || val === 5 || val === 7) {
        this.settings.matchTarget = val;
        this.persist();
        this.renderHUD();
      }
    });

    this.ui.resetStatsBtn.addEventListener('click', () => {
      this.stats = { ...DEFAULT_STATS };
      this.renderStatsSummary();
      this.persist();
    });

    this.ui.nextHandBtn.addEventListener('click', () => {
      this.ui.resultDialog.close('next');
      this.startNextHand();
    });

    this.ui.newMatchFromResultBtn.addEventListener('click', () => {
      this.ui.resultDialog.close('new');
      this.startFreshMatch(true);
    });

    // Keyboard shortcuts for desktop Chrome (Space = Roll/Confirm, Z/Backspace = Undo, Esc = Deselect)
    window.addEventListener('keydown', (e) => {
      if (
        this.ui.settingsDialog.open ||
        this.ui.resultDialog.open ||
        this.ui.rulesDialog.open
      ) {
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (e.code === 'Space') {
        // Avoid double-trigger if a button is already focused
        if (tag === 'BUTTON') return;
        e.preventDefault();
        this.sound.unlock();
        if (this.phase === 'OPENING_ROLL') {
          const bounds = this.renderer.getDiceArenaBounds();
          void this.performOpeningRoll(buildClickThrowVector(bounds.width, bounds.height));
        } else if (this.phase === 'IDLE_WAIT_ROLL') {
          const bounds = this.renderer.getDiceArenaBounds();
          void this.performPlayerRoll(buildClickThrowVector(bounds.width, bounds.height));
        } else if (this.phase === 'TURN_CONFIRM') {
          this.confirmPlayerTurn();
        }
      } else if (e.code === 'KeyZ' || e.code === 'Backspace') {
        if (this.phase === 'PLAYER_MOVING' || this.phase === 'TURN_CONFIRM') {
          e.preventDefault();
          this.sound.unlock();
          this.performUndo();
        }
      } else if (e.code === 'Escape') {
        if (this.selectedOrigin !== null) {
          this.selectedOrigin = null;
          this.activeTargets = [];
          this.renderBoardOnly();
        }
      }
    });

    // Re-sync dice positions on resize/orientation change
    window.addEventListener('resize', () => {
      if (this.phase !== 'DICE_ANIMATING') {
        this.renderer.renderDiceState(
          this.dice,
          this.remainingDice,
          this.currentTurn
        );
      }
    });
  }

  private setupDialogFallbacks(): void {
    const dialogs = [this.ui.settingsDialog, this.ui.resultDialog, this.ui.rulesDialog];
    for (const dlg of dialogs) {
      dlg.addEventListener('close', () => {
        dlg.returnValue = '';
      });
    }

    // Prevent Esc from closing resultDialog into a soft-locked GAME_OVER state
    this.ui.resultDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
    });

    // Light-dismiss fallback for browsers without <dialog closedby="any">
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      for (const dlg of dialogs) {
        if (dlg.getAttribute('closedby') !== 'any') continue;
        let pressedOutside = false;
        const isOutside = (e: PointerEvent) => {
          const r = dlg.getBoundingClientRect();
          return (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          );
        };
        dlg.addEventListener('pointerdown', (e) => {
          pressedOutside = isOutside(e);
        });
        dlg.addEventListener('pointerup', (e) => {
          if (pressedOutside && isOutside(e)) {
            dlg.close();
          }
        });
      }
    }
  }

  private syncSettingsToUI(): void {
    this.ui.difficultySelect.value = this.difficulty;
    this.ui.soundToggle.checked = this.settings.soundEnabled;
    this.ui.hapticsToggle.checked = this.settings.hapticsEnabled;
    this.ui.autoEndToggle.checked = this.settings.autoEndTurn;
    this.ui.matchTargetSelect.value = String(this.settings.matchTarget);
  }

  public startFreshMatch(persistNow = true): void {
    this.sessionToken++;
    this.clearAutoEndTimer();
    cancelDiceRollAnimation();
    cancelCheckerAnimations(this.renderer.trailCanvas);
    this.board = createInitialBoard();
    this.phase = 'OPENING_ROLL';
    this.currentTurn = 'white';
    this.dice = null;
    this.remainingDice = [];
    this.score = { white: 0, black: 0 };
    this.handNumber = 1;
    this.previousHandWinner = null;
    this.selectedOrigin = null;
    this.activeTargets = [];
    this.hoverTargets = [];
    this.undoStack = [];
    if (persistNow) this.persist();
    this.renderAll();
  }

  public startNextHand(): void {
    this.sessionToken++;
    this.clearAutoEndTimer();
    cancelDiceRollAnimation();
    cancelCheckerAnimations(this.renderer.trailCanvas);
    this.board = createInitialBoard();
    this.handNumber++;
    this.dice = null;
    this.remainingDice = [];
    this.selectedOrigin = null;
    this.activeTargets = [];
    this.hoverTargets = [];
    this.undoStack = [];

    // Subsequent hands: previousHandWinner rolls first
    if (this.previousHandWinner === 'black') {
      this.currentTurn = 'black';
      this.phase = 'AI_THINKING';
      this.persist();
      this.renderAll();
      void this.startAITurn();
    } else {
      this.currentTurn = 'white';
      this.phase = 'IDLE_WAIT_ROLL';
      this.persist();
      this.renderAll();
    }
  }

  private async performOpeningRoll(throwVec: ThrowVector): Promise<void> {
    if (this.phase !== 'OPENING_ROLL') return;
    const token = this.sessionToken;
    this.phase = 'DICE_ANIMATING';
    this.renderHUD();

    const opening = rollOpeningDice();
    const bounds = this.renderer.getDiceArenaBounds();

    for (let idx = 0; idx < opening.attempts.length; idx++) {
      if (token !== this.sessionToken) return;
      const attempt = opening.attempts[idx];
      const isLast = idx === opening.attempts.length - 1;

      this.setStatus(
        opening.attempts.length > 1 && idx > 0
          ? 'Eşitlik bozuluyor — Tekrar Zar Atılıyor...'
          : 'Açılış Zarı Atılıyor (Beyaz vs Siyah)...'
      );

      this.renderer.prepareDiceForRoll(2, 'opening');
      await animatePhysicsDiceRoll(
        [attempt.whiteDie, attempt.blackDie],
        this.renderer.getDiceHandles(),
        bounds.width,
        bounds.height,
        idx === 0 ? throwVec : buildClickThrowVector(bounds.width, bounds.height),
        this.sound
      );

      if (token !== this.sessionToken) return;

      if (!isLast) {
        this.setStatus(`Eşit Geldi (${attempt.whiteDie} - ${attempt.blackDie})! Tekrar atılıyor...`);
        await this.sleep(800);
      }
    }

    if (token !== this.sessionToken) return;

    this.dice = opening.openingDice;
    this.remainingDice = expandDice(this.dice);
    this.currentTurn = opening.winner;
    this.undoStack = [];
    this.selectedOrigin = null;
    this.activeTargets = [];

    if (opening.winner === 'white') {
      this.setStatus(
        `Açılış Zarı Sizin (${opening.whiteDie} > ${opening.blackDie}) — Hamle Yapın!`
      );
      this.phase = 'PLAYER_MOVING';
      this.autoSelectBarIfNeeded();
      this.persist();
      this.renderAll();
    } else {
      this.setStatus(
        `Açılış Zarı Yapay Zekanın (${opening.blackDie} > ${opening.whiteDie})...`
      );
      this.phase = 'AI_THINKING';
      this.persist();
      this.renderAll();
      await this.sleep(420);
      if (token !== this.sessionToken) return;
      await this.executeAITurnWithCurrentDice(token);
    }
  }

  private async performPlayerRoll(throwVec: ThrowVector): Promise<void> {
    if (this.phase !== 'IDLE_WAIT_ROLL') return;
    const token = this.sessionToken;
    this.phase = 'DICE_ANIMATING';
    this.currentTurn = 'white';
    this.undoStack = [];
    this.selectedOrigin = null;
    this.activeTargets = [];
    this.hoverTargets = [];
    this.renderHUD();

    const rolled = rollDicePair();
    const bounds = this.renderer.getDiceArenaBounds();
    this.renderer.prepareDiceForRoll(2, 'white');
    this.setStatus('Zarlar Atılıyor...');

    await animatePhysicsDiceRoll(
      rolled,
      this.renderer.getDiceHandles(),
      bounds.width,
      bounds.height,
      throwVec,
      this.sound
    );

    if (token !== this.sessionToken) return;

    this.dice = rolled;
    this.remainingDice = expandDice(rolled);
    const constraints = getTurnConstraints(this.board, 'white', this.remainingDice);

    if (constraints.maxDice === 0) {
      this.phase = 'NO_MOVES_GELE';
      this.sound.playGele();
      this.persist();
      this.renderAll();
      await this.sleep(1200);
      if (token !== this.sessionToken) return;
      await this.startAITurn();
      return;
    }

    this.phase = 'PLAYER_MOVING';
    this.autoSelectBarIfNeeded();
    this.persist();
    this.renderAll();
  }

  private autoSelectBarIfNeeded(): void {
    if (this.board.bar.white > 0) {
      const targets = getReachableTargetsForSource(
        this.board,
        'white',
        this.remainingDice,
        'bar'
      );
      if (targets.length > 0) {
        this.selectedOrigin = 'bar';
        this.activeTargets = targets;
      }
    }
  }

  private handleOriginOrTargetClick(pointIndex: number | 'bar'): void {
    if (this.phase !== 'PLAYER_MOVING') return;

    // 1. Check if clicked point is an active destination target
    if (pointIndex !== 'bar' && this.selectedOrigin !== null) {
      const target = this.activeTargets.find((t) => t.to === pointIndex);
      if (target) {
        this.executePlayerTarget(target);
        return;
      }
    }

    // 2. Otherwise check if clicked origin is selectable
    const selectable = getSelectableOrigins(this.board, 'white', this.remainingDice);
    if (selectable.has(pointIndex)) {
      if (this.selectedOrigin === pointIndex) {
        this.selectedOrigin = null;
        this.activeTargets = [];
      } else {
        this.selectedOrigin = pointIndex;
        this.activeTargets = getReachableTargetsForSource(
          this.board,
          'white',
          this.remainingDice,
          pointIndex
        );
      }
      this.hoverTargets = [];
      this.renderAll();
    } else if (this.selectedOrigin !== null) {
      this.selectedOrigin = null;
      this.activeTargets = [];
      this.renderAll();
    }
  }

  private handleBearOffClick(): void {
    if (this.phase !== 'PLAYER_MOVING' || this.selectedOrigin === null) return;
    const offTarget = this.activeTargets.find((t) => t.to === 'off');
    if (offTarget) {
      this.executePlayerTarget(offTarget);
    }
  }

  private handleOriginDoubleClick(origin: MoveOrigin): void {
    if (this.phase !== 'PLAYER_MOVING') return;
    const legalSteps = getLegalNextSingleMoves(this.board, 'white', this.remainingDice);
    const matching = legalSteps.filter((m) => m.from === origin);
    if (matching.length === 0) return;

    // Prefer bearing off, then hitting, then highest die
    matching.sort((a, b) => {
      if (a.to === 'off' && b.to !== 'off') return -1;
      if (b.to === 'off' && a.to !== 'off') return 1;
      if (a.hit !== b.hit) return a.hit ? -1 : 1;
      return b.die - a.die;
    });

    const chosen = matching[0];
    this.executePlayerTarget({
      to: chosen.to,
      steps: [chosen],
      totalDice: [chosen.die],
      hasHit: chosen.hit,
    });
  }

  private handleOriginHover(origin: MoveOrigin): void {
    if (this.phase !== 'PLAYER_MOVING' || this.selectedOrigin !== null) return;
    const selectable = getSelectableOrigins(this.board, 'white', this.remainingDice);
    if (!selectable.has(origin)) {
      if (this.hoverTargets.length > 0) {
        this.hoverTargets = [];
        this.renderBoardOnly();
      }
      return;
    }
    this.hoverTargets = getReachableTargetsForSource(
      this.board,
      'white',
      this.remainingDice,
      origin
    );
    this.renderBoardOnly();
  }

  private clearHoverPreview(): void {
    if (this.hoverTargets.length === 0) return;
    this.hoverTargets = [];
    this.renderBoardOnly();
  }

  private executePlayerTarget(target: ComboTarget): void {
    if (this.phase !== 'PLAYER_MOVING') return;
    this.clearAutoEndTimer();

    // Save undo snapshot before applying this single or combo move
    this.undoStack.push({
      board: cloneBoard(this.board),
      remainingDice: this.remainingDice.slice(),
    });

    // Capture visual anchors before mutating board for motion trail
    const boardRect = this.renderer.boardEl.getBoundingClientRect();
    const fromAnchor = this.renderer.getLocationAnchor(target.steps[0].from, 'white');
    const toAnchor = this.renderer.getLocationAnchor(target.to, 'white');

    let nextBoard = cloneBoard(this.board);
    const nextRem = this.remainingDice.slice();
    for (const step of target.steps) {
      nextBoard = applySingleMove(nextBoard, 'white', step);
      const dieIdx = nextRem.indexOf(step.die);
      if (dieIdx !== -1) nextRem.splice(dieIdx, 1);
    }

    this.board = nextBoard;
    this.remainingDice = nextRem;
    this.selectedOrigin = null;
    this.activeTargets = [];
    this.hoverTargets = [];

    if (target.hasHit) {
      this.sound.playCheckerHit();
    } else {
      this.sound.playCheckerPlace();
    }

    void animateCheckerWithTrail({
      overlayEl: this.renderer.overlayEl,
      trailCanvas: this.renderer.trailCanvas,
      boardRect,
      from: fromAnchor,
      to: toAnchor,
      color: 'white',
      isHit: target.hasHit,
      durationMs: 210,
    });

    const win = checkWinner(this.board);
    if (win) {
      this.handleWin(win);
      return;
    }

    const nextConstraints = getTurnConstraints(this.board, 'white', this.remainingDice);
    if (this.remainingDice.length === 0 || nextConstraints.maxDice === 0) {
      this.phase = 'TURN_CONFIRM';
      this.persist();
      this.renderAll();
      if (this.settings.autoEndTurn) {
        this.scheduleAutoConfirm();
      }
    } else {
      this.autoSelectBarIfNeeded();
      this.persist();
      this.renderAll();
    }
  }

  private scheduleAutoConfirm(): void {
    this.clearAutoEndTimer();
    this.autoEndTimer = window.setTimeout(() => {
      this.autoEndTimer = null;
      if (this.phase === 'TURN_CONFIRM') {
        this.confirmPlayerTurn();
      }
    }, 380);
  }

  private clearAutoEndTimer(): void {
    if (this.autoEndTimer !== null) {
      clearTimeout(this.autoEndTimer);
      this.autoEndTimer = null;
    }
  }

  private performUndo(): void {
    if (this.phase !== 'PLAYER_MOVING' && this.phase !== 'TURN_CONFIRM') return;
    const snap = this.undoStack.pop();
    if (!snap) return;

    this.clearAutoEndTimer();
    cancelCheckerAnimations(this.renderer.trailCanvas);
    this.board = snap.board;
    this.remainingDice = snap.remainingDice;
    this.selectedOrigin = null;
    this.activeTargets = [];
    this.hoverTargets = [];
    this.phase = 'PLAYER_MOVING';
    this.sound.playUndo();
    this.autoSelectBarIfNeeded();
    this.persist();
    this.renderAll();
  }

  private confirmPlayerTurn(): void {
    if (this.phase !== 'TURN_CONFIRM') return;
    this.clearAutoEndTimer();
    this.undoStack = [];
    this.selectedOrigin = null;
    this.activeTargets = [];
    this.hoverTargets = [];
    void this.startAITurn();
  }

  private async resumeGeleTransition(): Promise<void> {
    const token = this.sessionToken;
    await this.sleep(900);
    if (token !== this.sessionToken) return;

    if (this.currentTurn === 'white') {
      await this.startAITurn();
    } else {
      this.currentTurn = 'white';
      this.phase = 'IDLE_WAIT_ROLL';
      this.persist();
      this.renderAll();
    }
  }

  private async resumeOrRunAITurn(): Promise<void> {
    const token = this.sessionToken;
    if (this.dice && this.dice.length === 2) {
      await this.executeAITurnWithCurrentDice(token);
    } else {
      await this.startAITurn();
    }
  }

  private async startAITurn(): Promise<void> {
    const token = this.sessionToken;
    this.currentTurn = 'black';
    this.phase = 'DICE_ANIMATING';
    this.undoStack = [];
    this.selectedOrigin = null;
    this.activeTargets = [];
    this.hoverTargets = [];
    this.renderAll();

    await this.sleep(240);
    if (token !== this.sessionToken) return;

    const rolled = rollDicePair();
    const bounds = this.renderer.getDiceArenaBounds();
    this.renderer.prepareDiceForRoll(2, 'black');
    this.setStatus('Yapay Zeka Zar Atıyor...');

    await animatePhysicsDiceRoll(
      rolled,
      this.renderer.getDiceHandles(),
      bounds.width,
      bounds.height,
      buildClickThrowVector(bounds.width, bounds.height),
      this.sound
    );

    if (token !== this.sessionToken) return;

    this.dice = rolled;
    this.remainingDice = expandDice(rolled);
    this.phase = 'AI_THINKING';
    this.persist();
    this.renderAll();

    await this.executeAITurnWithCurrentDice(token);
  }

  private async executeAITurnWithCurrentDice(token: number): Promise<void> {
    if (!this.dice) return;
    this.phase = 'AI_THINKING';
    this.renderHUD();

    const startThink = performance.now();
    const sequence = await this.runAIInWorker(
      this.board,
      'black',
      this.dice,
      this.difficulty
    );
    if (token !== this.sessionToken) return;

    // Brief minimum think pause so player can read the AI's dice roll
    const elapsed = performance.now() - startThink;
    if (elapsed < 340) {
      await this.sleep(340 - elapsed);
      if (token !== this.sessionToken) return;
    }

    if (!sequence || sequence.moves.length === 0) {
      this.phase = 'NO_MOVES_GELE';
      this.sound.playGele();
      this.renderAll();
      await this.sleep(1200);
      if (token !== this.sessionToken) return;

      this.currentTurn = 'white';
      this.phase = 'IDLE_WAIT_ROLL';
      this.persist();
      this.renderAll();
      return;
    }

    this.phase = 'AI_ANIMATING';
    this.renderAll();

    for (const move of sequence.moves) {
      if (token !== this.sessionToken) return;
      await this.animateSingleAIMove(move, token);
      if (token !== this.sessionToken) return;
      await this.sleep(110);
    }

    const win = checkWinner(this.board);
    if (win) {
      this.handleWin(win);
      return;
    }

    this.currentTurn = 'white';
    this.phase = 'IDLE_WAIT_ROLL';
    this.persist();
    this.renderAll();
  }

  private async animateSingleAIMove(move: SingleMove, token: number): Promise<void> {
    const boardRect = this.renderer.boardEl.getBoundingClientRect();
    const fromAnchor = this.renderer.getLocationAnchor(move.from, 'black');
    const toAnchor = this.renderer.getLocationAnchor(move.to, 'black');

    if (move.hit) {
      this.sound.playCheckerHit();
    } else {
      this.sound.playCheckerPlace();
    }

    await animateCheckerWithTrail({
      overlayEl: this.renderer.overlayEl,
      trailCanvas: this.renderer.trailCanvas,
      boardRect,
      from: fromAnchor,
      to: toAnchor,
      color: 'black',
      isHit: move.hit,
      durationMs: 320,
    });

    if (token !== this.sessionToken) return;

    this.board = applySingleMove(this.board, 'black', move);
    const dieIdx = this.remainingDice.indexOf(move.die);
    if (dieIdx !== -1) this.remainingDice.splice(dieIdx, 1);

    this.renderAll();
  }

  private handleWin(win: WinResult): void {
    this.phase = 'GAME_OVER';
    this.previousHandWinner = win.winner;
    this.score[win.winner] += win.points;

    this.stats.gamesPlayed++;
    if (win.winner === 'white') {
      this.stats.wins++;
      if (win.isMars) this.stats.marsWins++;
    } else {
      this.stats.losses++;
      if (win.isMars) this.stats.marsLosses++;
    }

    const matchFinished =
      this.score.white >= this.settings.matchTarget ||
      this.score.black >= this.settings.matchTarget;

    if (matchFinished && win.winner === 'white') {
      this.stats.matchesWon++;
    }

    this.sound.playWin(win.isMars);
    this.persist();
    this.renderAll();

    // Populate and show native <dialog> modal
    const isPlayerWin = win.winner === 'white';
    const marsText = win.isMars ? ' (MARS — 2 Puan!)' : ' (1 Puan)';
    if (matchFinished) {
      this.ui.resultTitleEl.textContent = isPlayerWin
        ? 'Tebrikler! Seriyi Kazandınız!'
        : 'Seriyi Yapay Zeka Kazandı';
      this.ui.resultBodyEl.textContent = `${isPlayerWin ? 'Bu eli siz aldınız' : 'Bu eli yapay zeka aldı'}${marsText}. Seri Skoru: Siz ${this.score.white} – ${this.score.black} YZ (Hedef: ${this.settings.matchTarget})`;
      this.ui.nextHandBtn.hidden = true;
    } else {
      this.ui.resultTitleEl.textContent = isPlayerWin
        ? `Eli Kazandınız!${win.isMars ? ' (MARS!)' : ''}`
        : `Eli Yapay Zeka Kazandı${win.isMars ? ' (MARS!)' : ''}`;
      this.ui.resultBodyEl.textContent = `${win.points} puan eklendi. Güncel Seri Skoru: Siz ${this.score.white} – ${this.score.black} YZ (Hedef: ${this.settings.matchTarget}). Sonraki elde ${isPlayerWin ? 'siz' : 'yapay zeka'} başlayacak.`;
      this.ui.nextHandBtn.hidden = false;
    }

    if (!this.ui.resultDialog.open) {
      this.ui.resultDialog.showModal();
    }
  }

  private renderAll(): void {
    this.renderBoardOnly();
    this.renderHUD();
    if (this.phase !== 'DICE_ANIMATING') {
      this.renderer.renderDiceState(this.dice, this.remainingDice, this.currentTurn);
    }
  }

  private renderBoardOnly(): void {
    const selectableOrigins =
      this.phase === 'PLAYER_MOVING'
        ? getSelectableOrigins(this.board, 'white', this.remainingDice)
        : new Set<MoveOrigin>();

    this.renderer.render(this.board, {
      selectableOrigins,
      selectedOrigin: this.selectedOrigin,
      activeTargets: this.activeTargets,
      hoverTargets: this.hoverTargets,
      showRollHint: this.phase === 'IDLE_WAIT_ROLL' || this.phase === 'OPENING_ROLL',
    });
  }

  private renderHUD(): void {
    this.ui.playerScoreEl.textContent = String(this.score.white);
    this.ui.aiScoreEl.textContent = String(this.score.black);
    this.ui.matchTargetEl.textContent = String(this.settings.matchTarget);
    this.ui.playerPipEl.textContent = String(getPipCount(this.board, 'white'));
    this.ui.aiPipEl.textContent = String(getPipCount(this.board, 'black'));
    this.ui.handLabelEl.textContent = `El #${this.handNumber}`;

    this.ui.rollBtn.disabled =
      this.phase !== 'IDLE_WAIT_ROLL' && this.phase !== 'OPENING_ROLL';
    this.ui.rollBtn.textContent =
      this.phase === 'OPENING_ROLL' ? 'Açılış Zarı At' : 'Zar At';

    this.ui.undoBtn.disabled =
      (this.phase !== 'PLAYER_MOVING' && this.phase !== 'TURN_CONFIRM') ||
      this.undoStack.length === 0;

    this.ui.confirmBtn.disabled = this.phase !== 'TURN_CONFIRM';
    this.ui.confirmBtn.classList.toggle('btn--pulse', this.phase === 'TURN_CONFIRM');

    switch (this.phase) {
      case 'OPENING_ROLL':
        this.setStatus('İlk El: Açılış zarı için dokunun, savurun veya Space tuşuna basın');
        break;
      case 'IDLE_WAIT_ROLL':
        this.setStatus('Sıra Sizde — Zar atmak için tahtayı savurun veya Zar At’a basın');
        break;
      case 'NO_MOVES_GELE':
        this.setStatus(
          this.currentTurn === 'white'
            ? 'Hamle Yok — Gele! Sıra Yapay Zekaya geçiyor...'
            : 'Yapay Zeka Gele! Sıra Size geçiyor...'
        );
        break;
      case 'PLAYER_MOVING': {
        if (this.board.bar.white > 0) {
          this.setStatus(`Kırık pulunuzu oyuna sokun (${this.remainingDice.join(', ')})`);
        } else {
          this.setStatus(
            `Hamlenizi yapın • Kalan Zar: ${this.remainingDice.join(' - ')}`
          );
        }
        break;
      }
      case 'TURN_CONFIRM':
        this.setStatus(
          this.settings.autoEndTurn
            ? 'Hamle tamamlandı, tur geçiliyor...'
            : 'Zarlar oynandı — "Turu Bitir" (Space) veya "Geri Al" (Z)'
        );
        break;
      case 'AI_THINKING':
        this.setStatus(
          this.difficulty === 'hard'
            ? 'Yapay Zeka (Zor) en iyi olasılığı hesaplıyor...'
            : 'Yapay Zeka düşünüyor...'
        );
        break;
      case 'AI_ANIMATING':
        this.setStatus('Yapay Zeka hamlesini oynuyor...');
        break;
      case 'GAME_OVER':
        this.setStatus('El tamamlandı!');
        break;
      default:
        break;
    }
  }

  private renderStatsSummary(): void {
    const winRate =
      this.stats.gamesPlayed > 0
        ? Math.round((this.stats.wins / this.stats.gamesPlayed) * 100)
        : 0;
    this.ui.statsSummaryEl.innerHTML = `
      <div class="stats-grid">
        <div><span>Oynanan El</span><strong>${this.stats.gamesPlayed}</strong></div>
        <div><span>Galibiyet</span><strong>${this.stats.wins} (%${winRate})</strong></div>
        <div><span>Mars Galibiyet</span><strong>${this.stats.marsWins}</strong></div>
        <div><span>Kazanılan Seri</span><strong>${this.stats.matchesWon}</strong></div>
      </div>
    `;
  }

  private setStatus(msg: string): void {
    this.ui.statusBanner.textContent = msg;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
