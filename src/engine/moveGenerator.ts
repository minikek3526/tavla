import {
  NUM_POINTS,
  applySingleMove,
  areAllCheckersHome,
  getCheckerCount,
  getDirection,
  getDistanceToOff,
  getEntryPointIndex,
  getOpponent,
  serializeBoard,
} from './board';
import type {
  BoardState,
  ComboTarget,
  MoveOrigin,
  Player,
  SingleMove,
  TurnMoveSequence,
} from './types';

export function expandDice(dice: [number, number]): number[] {
  return dice[0] === dice[1] ? [dice[0], dice[0], dice[0], dice[0]] : [dice[0], dice[1]];
}

function removeDieAt(dice: number[], index: number): number[] {
  const next = dice.slice();
  next.splice(index, 1);
  return next;
}

function removeDieValue(dice: number[], dieValue: number): number[] {
  const idx = dice.indexOf(dieValue);
  if (idx === -1) return dice.slice();
  return removeDieAt(dice, idx);
}

function getFurthestBackHomeDistance(board: BoardState, player: Player): number {
  if (player === 'white') {
    for (let i = 5; i >= 0; i--) {
      if (board.points[i] > 0) return i + 1;
    }
  } else {
    for (let i = 18; i < NUM_POINTS; i++) {
      if (board.points[i] < 0) return 24 - i;
    }
  }
  return 0;
}

/**
 * Generates all pseudo-legal single moves for one die value (ignoring full-turn max-dice constraints).
 */
export function generateSingleDieMoves(
  board: BoardState,
  player: Player,
  die: number
): SingleMove[] {
  const opp = getOpponent(player);
  const moves: SingleMove[] = [];

  // Mandatory bar priority
  if (board.bar[player] > 0) {
    const entry = getEntryPointIndex(player, die);
    const oppCount = getCheckerCount(board, entry, opp);
    if (oppCount <= 1) {
      moves.push({
        from: 'bar',
        to: entry,
        die,
        hit: oppCount === 1,
      });
    }
    return moves;
  }

  const allHome = areAllCheckersHome(board, player);
  const dir = getDirection(player);
  const furthestHomeDist = allHome ? getFurthestBackHomeDistance(board, player) : 0;

  for (let i = 0; i < NUM_POINTS; i++) {
    if (getCheckerCount(board, i, player) <= 0) continue;

    const to = i + dir * die;
    if (to >= 0 && to < NUM_POINTS) {
      const oppCount = getCheckerCount(board, to, opp);
      if (oppCount <= 1) {
        moves.push({
          from: i,
          to,
          die,
          hit: oppCount === 1,
        });
      }
    } else if (allHome) {
      const dist = getDistanceToOff(player, i);
      if (dist === die || (die > dist && dist === furthestHomeDist)) {
        moves.push({
          from: i,
          to: 'off',
          die,
          hit: false,
        });
      }
    }
  }

  return moves;
}

interface RawSequence {
  moves: SingleMove[];
  usedDice: number[];
  resultBoard: BoardState;
}

/**
 * Generates all legal complete turn move sequences according to Turkish Tavla rules:
 * - Bar priority
 * - Doubles give 4 moves of the same die
 * - Must play the maximum possible number of dice
 * - If only 1 of 2 unequal dice can be played, must play the larger playable die
 * - Exact bearing-off backward-point priority
 *
 * Sequences are deduplicated by final resulting board state.
 */
export function generateLegalTurnSequences(
  board: BoardState,
  player: Player,
  dice: [number, number]
): TurnMoveSequence[] {
  return generateLegalTurnSequencesFromRemaining(board, player, expandDice(dice));
}

export function generateLegalTurnSequencesFromRemaining(
  board: BoardState,
  player: Player,
  remainingDice: number[]
): TurnMoveSequence[] {
  if (remainingDice.length === 0) return [];

  const allTerminal: RawSequence[] = [];
  const visited = new Set<string>();

  function dfs(curBoard: BoardState, remDice: number[], moves: SingleMove[], usedDice: number[]): void {
    const stateKey = `${serializeBoard(curBoard)}#${remDice.slice().sort((a, b) => a - b).join(',')}`;
    if (visited.has(stateKey)) return;
    visited.add(stateKey);

    if (remDice.length === 0) {
      allTerminal.push({ moves, usedDice, resultBoard: curBoard });
      return;
    }

    let movedAny = false;
    const triedDice = new Set<number>();

    for (let i = 0; i < remDice.length; i++) {
      const die = remDice[i];
      if (triedDice.has(die)) continue;
      triedDice.add(die);

      const singleMoves = generateSingleDieMoves(curBoard, player, die);
      if (singleMoves.length === 0) continue;

      const nextRem = removeDieAt(remDice, i);
      for (const m of singleMoves) {
        movedAny = true;
        const nextBoard = applySingleMove(curBoard, player, m);
        dfs(nextBoard, nextRem, [...moves, m], [...usedDice, die]);
      }
    }

    if (!movedAny && moves.length > 0) {
      allTerminal.push({ moves, usedDice, resultBoard: curBoard });
    }
  }

  dfs(board, remainingDice, [], []);

  if (allTerminal.length === 0) return [];

  let maxUsed = 0;
  for (const seq of allTerminal) {
    if (seq.usedDice.length > maxUsed) {
      maxUsed = seq.usedDice.length;
    }
  }

  let filtered = allTerminal.filter((s) => s.usedDice.length === maxUsed);

  // Forced higher die rule: when starting with 2 distinct dice and only 1 die can be used,
  // only the larger playable die is legal.
  if (maxUsed === 1 && remainingDice.length === 2 && remainingDice[0] !== remainingDice[1]) {
    let maxSingleDie = 0;
    for (const seq of filtered) {
      if (seq.usedDice[0] > maxSingleDie) {
        maxSingleDie = seq.usedDice[0];
      }
    }
    filtered = filtered.filter((s) => s.usedDice[0] === maxSingleDie);
  }

  // Deduplicate by final board state
  const byBoard = new Map<string, TurnMoveSequence>();
  for (const seq of filtered) {
    const key = serializeBoard(seq.resultBoard);
    if (!byBoard.has(key)) {
      byBoard.set(key, seq);
    }
  }

  return Array.from(byBoard.values());
}

export interface TurnConstraints {
  maxDice: number;
  forcedSingleDie: number | null;
}

/**
 * Computes max playable dice and forced higher die (if applicable) using memoized DFS.
 */
export function getTurnConstraints(
  board: BoardState,
  player: Player,
  remainingDice: number[]
): TurnConstraints {
  if (remainingDice.length === 0) {
    return { maxDice: 0, forcedSingleDie: null };
  }

  const memo = new Map<string, number>();

  function maxPlayable(curBoard: BoardState, remDice: number[]): number {
    if (remDice.length === 0) return 0;
    const key = `${serializeBoard(curBoard)}#${remDice.slice().sort((a, b) => a - b).join(',')}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    let best = 0;
    const tried = new Set<number>();
    for (let i = 0; i < remDice.length; i++) {
      const die = remDice[i];
      if (tried.has(die)) continue;
      tried.add(die);

      const moves = generateSingleDieMoves(curBoard, player, die);
      if (moves.length === 0) continue;

      const nextRem = removeDieAt(remDice, i);
      for (const m of moves) {
        const nextBoard = applySingleMove(curBoard, player, m);
        const sub = 1 + maxPlayable(nextBoard, nextRem);
        if (sub > best) best = sub;
        if (best === remDice.length) {
          memo.set(key, best);
          return best;
        }
      }
    }

    memo.set(key, best);
    return best;
  }

  const maxDice = maxPlayable(board, remainingDice);
  let forcedSingleDie: number | null = null;

  if (maxDice === 1 && remainingDice.length === 2 && remainingDice[0] !== remainingDice[1]) {
    const hi = Math.max(remainingDice[0], remainingDice[1]);
    const lo = Math.min(remainingDice[0], remainingDice[1]);
    if (generateSingleDieMoves(board, player, hi).length > 0) {
      forcedSingleDie = hi;
    } else if (generateSingleDieMoves(board, player, lo).length > 0) {
      forcedSingleDie = lo;
    }
  }

  return { maxDice, forcedSingleDie };
}

/**
 * Returns all legal immediate single steps from the current board & remaining dice
 * that keep the turn compliant with Turkish Tavla max-dice & higher-die rules.
 */
export function getLegalNextSingleMoves(
  board: BoardState,
  player: Player,
  remainingDice: number[],
  precomputedConstraints?: TurnConstraints
): SingleMove[] {
  const constraints = precomputedConstraints ?? getTurnConstraints(board, player, remainingDice);
  if (constraints.maxDice === 0) return [];

  const result: SingleMove[] = [];
  const triedDice = new Set<number>();

  for (let i = 0; i < remainingDice.length; i++) {
    const die = remainingDice[i];
    if (triedDice.has(die)) continue;
    triedDice.add(die);

    if (constraints.forcedSingleDie !== null && die !== constraints.forcedSingleDie) {
      continue;
    }

    const candidates = generateSingleDieMoves(board, player, die);
    const nextRem = removeDieAt(remainingDice, i);

    for (const m of candidates) {
      if (constraints.maxDice === 1) {
        result.push(m);
      } else {
        const nextBoard = applySingleMove(board, player, m);
        const sub = getTurnConstraints(nextBoard, player, nextRem);
        if (sub.maxDice === constraints.maxDice - 1) {
          result.push(m);
        }
      }
    }
  }

  return result;
}

/**
 * Returns all origins ('bar' or point index 0..23) that have at least one legal move right now.
 */
export function getSelectableOrigins(
  board: BoardState,
  player: Player,
  remainingDice: number[]
): Set<MoveOrigin> {
  const moves = getLegalNextSingleMoves(board, player, remainingDice);
  const origins = new Set<MoveOrigin>();
  for (const m of moves) {
    origins.add(m.from);
  }
  return origins;
}

/**
 * Computes all single and combo destinations reachable by moving the checker at `origin`
 * one or more steps using `remainingDice`, strictly respecting full-turn legality.
 */
export function getReachableTargetsForSource(
  board: BoardState,
  player: Player,
  remainingDice: number[],
  origin: MoveOrigin
): ComboTarget[] {
  const constraints = getTurnConstraints(board, player, remainingDice);
  if (constraints.maxDice === 0) return [];

  const targetMap = new Map<string, ComboTarget>();

  function explore(
    curBoard: BoardState,
    remDice: number[],
    curOrigin: MoveOrigin,
    steps: SingleMove[],
    usedDice: number[],
    hasHit: boolean,
    expectedRemMax: number
  ): void {
    const curConstraints: TurnConstraints =
      steps.length === 0
        ? constraints
        : { maxDice: expectedRemMax, forcedSingleDie: null };

    if (curConstraints.maxDice <= 0 || remDice.length === 0) return;

    const nextMoves = getLegalNextSingleMoves(curBoard, player, remDice, curConstraints);
    for (const m of nextMoves) {
      if (m.from !== curOrigin) continue;

      const newSteps = [...steps, m];
      const newUsed = [...usedDice, m.die];
      const newHasHit = hasHit || m.hit;
      const destKey = String(m.to);

      const existing = targetMap.get(destKey);
      if (
        !existing ||
        newSteps.length < existing.steps.length ||
        (newSteps.length === existing.steps.length && newHasHit && !existing.hasHit)
      ) {
        targetMap.set(destKey, {
          to: m.to,
          steps: newSteps,
          totalDice: newUsed,
          hasHit: newHasHit,
        });
      }

      if (m.to !== 'off' && expectedRemMax - 1 > 0) {
        const nextBoard = applySingleMove(curBoard, player, m);
        const nextRem = removeDieValue(remDice, m.die);
        explore(nextBoard, nextRem, m.to, newSteps, newUsed, newHasHit, expectedRemMax - 1);
      }
    }
  }

  explore(board, remainingDice, origin, [], [], false, constraints.maxDice);
  return Array.from(targetMap.values());
}
