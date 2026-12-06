import {
  NUM_POINTS,
  TOTAL_CHECKERS_PER_PLAYER,
  getCheckerCount,
  getOpponent,
  getPipCount,
} from './board';
import { generateLegalTurnSequences } from './moveGenerator';
import type { BoardState, Difficulty, Player, TurnMoveSequence } from './types';

interface DiceOutcome {
  dice: [number, number];
  weight: number;
}

const ALL_21_DICE_OUTCOMES: DiceOutcome[] = (() => {
  const list: DiceOutcome[] = [];
  for (let d1 = 1; d1 <= 6; d1++) {
    for (let d2 = d1; d2 <= 6; d2++) {
      list.push({
        dice: [d1, d2],
        weight: d1 === d2 ? 1 / 36 : 2 / 36,
      });
    }
  }
  return list;
})();

function isPureRace(board: BoardState): boolean {
  if (board.bar.white > 0 || board.bar.black > 0) return false;

  let maxWhite = -1;
  let minBlack = NUM_POINTS;
  for (let i = 0; i < NUM_POINTS; i++) {
    if (board.points[i] > 0 && i > maxWhite) maxWhite = i;
    if (board.points[i] < 0 && i < minBlack) minBlack = i;
  }

  return maxWhite < minBlack;
}

function getMadeAndPrimeScore(board: BoardState, player: Player): {
  madeScore: number;
  homeMadeCount: number;
  primeBonus: number;
} {
  let madeScore = 0;
  let homeMadeCount = 0;
  let currentPrime = 0;
  let maxPrime = 0;

  for (let i = 0; i < NUM_POINTS; i++) {
    const count = getCheckerCount(board, i, player);
    if (count >= 2) {
      currentPrime++;
      if (currentPrime > maxPrime) maxPrime = currentPrime;

      const distFromHome = player === 'white' ? i : 23 - i;
      if (distFromHome <= 5) {
        homeMadeCount++;
        // 5-pt (dist 4) and 4-pt (dist 3) are most valuable
        const homeWeights = [7, 9, 11, 13, 14, 10];
        madeScore += homeWeights[distFromHome];
      } else if (distFromHome <= 11) {
        madeScore += 6;
      } else if (distFromHome >= 18) {
        // Anchor in opponent's home board
        madeScore += distFromHome === 19 || distFromHome === 20 ? 11 : 7;
      } else {
        madeScore += 4;
      }

      if (count > 5 && distFromHome > 5) {
        madeScore -= (count - 5) * 2.2;
      }
    } else {
      currentPrime = 0;
    }
  }

  let primeBonus = 0;
  if (maxPrime >= 6) primeBonus = 48;
  else if (maxPrime === 5) primeBonus = 28;
  else if (maxPrime === 4) primeBonus = 14;
  else if (maxPrime === 3) primeBonus = 6;

  return { madeScore, homeMadeCount, primeBonus };
}

function getBlotPenalty(board: BoardState, player: Player): number {
  const opp = getOpponent(player);
  let penalty = 0;

  for (let i = 0; i < NUM_POINTS; i++) {
    if (getCheckerCount(board, i, player) !== 1) continue;

    // Determine how many pips away this blot is from bearing off (loss if hit)
    const distToOff = player === 'white' ? i + 1 : 24 - i;
    const pipLossWeight = 0.35 + distToOff * 0.04;

    // Check direct shot threats (1..6 steps behind)
    let directThreats = 0;
    if (board.bar[opp] > 0) {
      // Black enters on 0..5 (dist = i + 1); White enters on 18..23 (dist = 24 - i)
      const oppEntryDist = player === 'white' ? i + 1 : 24 - i;
      if (oppEntryDist >= 1 && oppEntryDist <= 6) {
        directThreats += 2.2;
      }
    }

    for (let d = 1; d <= 6; d++) {
      // Behind player's blot from opponent's travel direction:
      // White moves 23->0, so black attacks from smaller indices (i - d)
      // Black moves 0->23, so white attacks from larger indices (i + d)
      const attackerIdx = player === 'white' ? i - d : i + d;
      if (attackerIdx >= 0 && attackerIdx < NUM_POINTS) {
        if (getCheckerCount(board, attackerIdx, opp) > 0) {
          directThreats += 1.0;
        }
      }
    }

    // Indirect threats (7..12)
    let indirectThreats = 0;
    for (let d = 7; d <= 12; d++) {
      const attackerIdx = player === 'white' ? i - d : i + d;
      if (attackerIdx >= 0 && attackerIdx < NUM_POINTS) {
        if (getCheckerCount(board, attackerIdx, opp) > 0) {
          indirectThreats += 0.28;
        }
      }
    }

    if (directThreats > 0 || indirectThreats > 0) {
      penalty += (directThreats * 4.5 + indirectThreats * 2.0) * pipLossWeight;
    } else {
      // Unthreatened blot is only minor structural weakness
      penalty += 1.2;
    }
  }

  return penalty;
}

/**
 * Heuristic evaluation of a BoardState from `player`'s perspective.
 * Higher score = better for `player`.
 */
export function evaluateBoard(board: BoardState, player: Player): number {
  const opp = getOpponent(player);

  if (board.borneOff[player] === TOTAL_CHECKERS_PER_PLAYER) {
    return board.borneOff[opp] === 0 ? 150000 : 100000;
  }
  if (board.borneOff[opp] === TOTAL_CHECKERS_PER_PLAYER) {
    return board.borneOff[player] === 0 ? -150000 : -100000;
  }

  const myPip = getPipCount(board, player);
  const oppPip = getPipCount(board, opp);
  const pipDiff = oppPip - myPip;
  const borneDiff = board.borneOff[player] - board.borneOff[opp];

  if (isPureRace(board)) {
    // Pure race evaluation: pips, borne off checkers, and smoothness of home points
    let smoothness = 0;
    for (let i = 0; i < NUM_POINTS; i++) {
      const c = getCheckerCount(board, i, player);
      if (c > 0) {
        const dist = player === 'white' ? i : 23 - i;
        if (dist <= 5 && c >= 2) smoothness += 1.5;
        if (c > 4) smoothness -= (c - 4) * 1.2;
      }
    }
    return pipDiff * 1.35 + borneDiff * 14 + smoothness;
  }

  const myStructure = getMadeAndPrimeScore(board, player);
  const oppStructure = getMadeAndPrimeScore(board, opp);
  const myBlots = getBlotPenalty(board, player);
  const oppBlots = getBlotPenalty(board, opp);

  const barAdvantage =
    board.bar[opp] * (22 + myStructure.homeMadeCount * 3.5) -
    board.bar[player] * (24 + oppStructure.homeMadeCount * 3.5);

  return (
    pipDiff * 0.65 +
    borneDiff * 16 +
    barAdvantage +
    (myStructure.madeScore - oppStructure.madeScore) +
    (myStructure.primeBonus - oppStructure.primeBonus) +
    (oppBlots * 0.45 - myBlots)
  );
}

/**
 * Selects the best legal TurnMoveSequence for `player` given `dice` and `difficulty`.
 */
export function chooseBestTurnSequence(
  board: BoardState,
  player: Player,
  dice: [number, number],
  difficulty: Difficulty,
  randomFn: () => number = Math.random
): TurnMoveSequence | null {
  const sequences = generateLegalTurnSequences(board, player, dice);
  if (sequences.length === 0) return null;
  if (sequences.length === 1) return sequences[0];

  // Immediate win check
  for (const seq of sequences) {
    if (seq.resultBoard.borneOff[player] === TOTAL_CHECKERS_PER_PLAYER) {
      return seq;
    }
  }

  if (difficulty === 'easy') {
    if (randomFn() < 0.7) {
      const idx = Math.floor(randomFn() * sequences.length);
      return sequences[idx];
    }
    // 30% slight preference for hitting or making a point
    const scored = sequences.map((seq) => ({
      seq,
      score:
        seq.moves.reduce((acc, m) => acc + (m.hit ? 8 : 0), 0) +
        evaluateBoard(seq.resultBoard, player) * 0.15 +
        randomFn() * 6,
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored[0].seq;
  }

  const scored1Ply = sequences.map((seq) => ({
    seq,
    score: evaluateBoard(seq.resultBoard, player),
  }));
  scored1Ply.sort((a, b) => b.score - a.score);

  if (difficulty === 'medium') {
    return scored1Ply[0].seq;
  }

  // Hard: 2-ply Expectiminimax over all 21 opponent dice outcomes with top-K beam pruning
  const BEAM_K = 8;
  const candidates = scored1Ply.slice(0, Math.min(BEAM_K, scored1Ply.length));
  const opp = getOpponent(player);

  let bestSeq = candidates[0].seq;
  let bestExpectedValue = -Infinity;

  for (const cand of candidates) {
    let expectedValue = 0;

    for (const outcome of ALL_21_DICE_OUTCOMES) {
      const oppSeqs = generateLegalTurnSequences(cand.seq.resultBoard, opp, outcome.dice);
      if (oppSeqs.length === 0) {
        expectedValue += outcome.weight * evaluateBoard(cand.seq.resultBoard, player);
      } else {
        let worstForPlayer = Infinity;
        for (const oppSeq of oppSeqs) {
          const val = evaluateBoard(oppSeq.resultBoard, player);
          if (val < worstForPlayer) {
            worstForPlayer = val;
          }
        }
        expectedValue += outcome.weight * worstForPlayer;
      }
    }

    if (expectedValue > bestExpectedValue) {
      bestExpectedValue = expectedValue;
      bestSeq = cand.seq;
    }
  }

  return bestSeq;
}
