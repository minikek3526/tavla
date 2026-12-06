import type { BoardState, Player, SingleMove, WinResult } from './types';

export const TOTAL_CHECKERS_PER_PLAYER = 15;
export const NUM_POINTS = 24;

/**
 * Classic Turkish Tavla starting position:
 * - White moves 23 -> 0 (home: 0..5):
 *   points[23] = 2, points[12] = 5, points[7] = 3, points[5] = 5
 * - Black moves 0 -> 23 (home: 18..23):
 *   points[0] = -2, points[11] = -5, points[16] = -3, points[18] = -5
 */
export function createInitialBoard(): BoardState {
  const points = new Array<number>(NUM_POINTS).fill(0);
  // White
  points[23] = 2;
  points[12] = 5;
  points[7] = 3;
  points[5] = 5;
  // Black
  points[0] = -2;
  points[11] = -5;
  points[16] = -3;
  points[18] = -5;

  return {
    points,
    bar: { white: 0, black: 0 },
    borneOff: { white: 0, black: 0 },
  };
}

export function cloneBoard(board: BoardState): BoardState {
  return {
    points: board.points.slice(),
    bar: { white: board.bar.white, black: board.bar.black },
    borneOff: { white: board.borneOff.white, black: board.borneOff.black },
  };
}

export function getOpponent(player: Player): Player {
  return player === 'white' ? 'black' : 'white';
}

export function getDirection(player: Player): -1 | 1 {
  return player === 'white' ? -1 : 1;
}

export function getHomeRange(player: Player): [number, number] {
  return player === 'white' ? [0, 5] : [18, 23];
}

export function getCheckerCount(board: BoardState, pointIndex: number, player: Player): number {
  const val = board.points[pointIndex];
  if (player === 'white') {
    return val > 0 ? val : 0;
  }
  return val < 0 ? -val : 0;
}

export function getPointOwner(board: BoardState, pointIndex: number): Player | null {
  const val = board.points[pointIndex];
  if (val > 0) return 'white';
  if (val < 0) return 'black';
  return null;
}

export function getEntryPointIndex(player: Player, die: number): number {
  // White enters opponent home (23..18): die 1 -> 23, die 6 -> 18
  // Black enters opponent home (0..5): die 1 -> 0, die 6 -> 5
  return player === 'white' ? 24 - die : die - 1;
}

export function getDistanceToOff(player: Player, pointIndex: number): number {
  return player === 'white' ? pointIndex + 1 : 24 - pointIndex;
}

export function areAllCheckersHome(board: BoardState, player: Player): boolean {
  if (board.bar[player] > 0) return false;
  if (player === 'white') {
    for (let i = 6; i < NUM_POINTS; i++) {
      if (board.points[i] > 0) return false;
    }
    return true;
  } else {
    for (let i = 0; i < 18; i++) {
      if (board.points[i] < 0) return false;
    }
    return true;
  }
}

export function getPipCount(board: BoardState, player: Player): number {
  let pips = board.bar[player] * 25;
  if (player === 'white') {
    for (let i = 0; i < NUM_POINTS; i++) {
      if (board.points[i] > 0) {
        pips += board.points[i] * (i + 1);
      }
    }
  } else {
    for (let i = 0; i < NUM_POINTS; i++) {
      if (board.points[i] < 0) {
        pips += -board.points[i] * (24 - i);
      }
    }
  }
  return pips;
}

export function applySingleMove(board: BoardState, player: Player, move: SingleMove): BoardState {
  const next = cloneBoard(board);
  applySingleMoveInPlace(next, player, move);
  return next;
}

export function applySingleMoveInPlace(board: BoardState, player: Player, move: SingleMove): void {
  const sign = player === 'white' ? 1 : -1;
  const opp = getOpponent(player);

  // Remove from origin
  if (move.from === 'bar') {
    if (board.bar[player] <= 0) {
      throw new Error(`Invalid move: no ${player} checker on bar`);
    }
    board.bar[player] -= 1;
  } else {
    const count = getCheckerCount(board, move.from, player);
    if (count <= 0) {
      throw new Error(`Invalid move: no ${player} checker at point ${move.from}`);
    }
    board.points[move.from] -= sign;
  }

  // Place on destination
  if (move.to === 'off') {
    board.borneOff[player] += 1;
  } else {
    const oppCount = getCheckerCount(board, move.to, opp);
    if (oppCount > 1) {
      throw new Error(`Invalid move: point ${move.to} is blocked by ${opp}`);
    }
    if (oppCount === 1) {
      board.points[move.to] = sign;
      board.bar[opp] += 1;
    } else {
      board.points[move.to] += sign;
    }
  }
}

export function checkWinner(board: BoardState): WinResult | null {
  if (board.borneOff.white === TOTAL_CHECKERS_PER_PLAYER) {
    const isMars = board.borneOff.black === 0;
    return { winner: 'white', points: isMars ? 2 : 1, isMars };
  }
  if (board.borneOff.black === TOTAL_CHECKERS_PER_PLAYER) {
    const isMars = board.borneOff.white === 0;
    return { winner: 'black', points: isMars ? 2 : 1, isMars };
  }
  return null;
}

export function serializeBoard(board: BoardState): string {
  return `${board.points.join(',')}|${board.bar.white},${board.bar.black}|${board.borneOff.white},${board.borneOff.black}`;
}

export function assertBoardInvariants(board: BoardState): void {
  if (!Array.isArray(board.points) || board.points.length !== NUM_POINTS) {
    throw new Error(`Board points must have length ${NUM_POINTS}`);
  }
  if (board.bar.white < 0 || board.bar.black < 0 || !Number.isInteger(board.bar.white) || !Number.isInteger(board.bar.black)) {
    throw new Error(`Invalid bar counts: ${JSON.stringify(board.bar)}`);
  }
  if (
    board.borneOff.white < 0 ||
    board.borneOff.black < 0 ||
    !Number.isInteger(board.borneOff.white) ||
    !Number.isInteger(board.borneOff.black)
  ) {
    throw new Error(`Invalid borneOff counts: ${JSON.stringify(board.borneOff)}`);
  }

  let whiteSum = board.bar.white + board.borneOff.white;
  let blackSum = board.bar.black + board.borneOff.black;

  for (let i = 0; i < NUM_POINTS; i++) {
    const v = board.points[i];
    if (!Number.isInteger(v)) {
      throw new Error(`Non-integer checker count at point ${i}: ${v}`);
    }
    if (v > TOTAL_CHECKERS_PER_PLAYER || v < -TOTAL_CHECKERS_PER_PLAYER) {
      throw new Error(`Out-of-range checker count at point ${i}: ${v}`);
    }
    if (v > 0) whiteSum += v;
    else if (v < 0) blackSum += -v;
  }

  if (whiteSum !== TOTAL_CHECKERS_PER_PLAYER) {
    throw new Error(`White checker conservation violated: expected 15, got ${whiteSum}`);
  }
  if (blackSum !== TOTAL_CHECKERS_PER_PLAYER) {
    throw new Error(`Black checker conservation violated: expected 15, got ${blackSum}`);
  }
}
