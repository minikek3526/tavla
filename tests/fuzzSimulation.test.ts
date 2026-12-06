import { describe, expect, it } from 'vitest';
import { chooseBestTurnSequence } from '../src/engine/ai';
import {
  applySingleMove,
  assertBoardInvariants,
  checkWinner,
  createInitialBoard,
} from '../src/engine/board';
import {
  expandDice,
  generateLegalTurnSequences,
  getLegalNextSingleMoves,
  getTurnConstraints,
} from '../src/engine/moveGenerator';
import { rollDicePair, rollOpeningDice } from '../src/engine/rng';
import type { Difficulty, Player } from '../src/engine/types';

// Fast deterministic PRNG (Mulberry32) so 1,000+ game fuzz suite is 100% reproducible and fast
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('1.000+ Oyunluk Otomatik AI-vs-AI Fuzzing & Kural Doğrulama Paketi', () => {
  it('1.050 tam oyun boyunca sıfır invariant ihlali, sıfır kilitlenme ve tam kural uyumu sağlar', () => {
    const TOTAL_GAMES = 1050;
    const rng = createSeededRng(20261201);
    const dieRoll = () => Math.floor(rng() * 6) + 1;

    let whiteWins = 0;
    let blackWins = 0;
    let marsCount = 0;
    let geleCount = 0;
    let totalTurns = 0;

    const matchups: Array<[Difficulty, Difficulty]> = [
      ['easy', 'easy'],
      ['easy', 'medium'],
      ['medium', 'medium'],
    ];

    for (let g = 0; g < TOTAL_GAMES; g++) {
      let board = createInitialBoard();
      assertBoardInvariants(board);

      const [whiteDiff, blackDiff] = matchups[g % matchups.length];
      const opening = rollOpeningDice(dieRoll);
      let currentPlayer: Player = opening.winner;
      let turnDice: [number, number] = opening.openingDice;
      let winner = checkWinner(board);
      let turns = 0;

      while (!winner) {
        turns++;
        totalTurns++;
        if (turns > 2000) {
          throw new Error(
            `Game #${g} (${whiteDiff} vs ${blackDiff}) exceeded 2000 turns! bar=${JSON.stringify(board.bar)} borneOff=${JSON.stringify(board.borneOff)} points=${JSON.stringify(board.points)}`
          );
        }

        const expanded = expandDice(turnDice);
        const constraints = getTurnConstraints(board, currentPlayer, expanded);
        const legalSequences = generateLegalTurnSequences(board, currentPlayer, turnDice);

        if (constraints.maxDice === 0) {
          expect(legalSequences).toHaveLength(0);
          geleCount++;
        } else {
          expect(legalSequences.length).toBeGreaterThan(0);

          // Verify every legal sequence strictly satisfies maxDice & forcedSingleDie
          for (const seq of legalSequences) {
            expect(seq.usedDice.length).toBe(constraints.maxDice);
            if (constraints.forcedSingleDie !== null) {
              expect(seq.usedDice[0]).toBe(constraints.forcedSingleDie);
            }
          }

          const diff = currentPlayer === 'white' ? whiteDiff : blackDiff;
          const chosen = chooseBestTurnSequence(board, currentPlayer, turnDice, diff, rng);
          expect(chosen).not.toBeNull();

          // Step-by-step replay & invariant verification
          let stepBoard = board;
          let rem = expanded.slice();
          for (const move of chosen!.moves) {
            const validNext = getLegalNextSingleMoves(stepBoard, currentPlayer, rem);
            const isStepLegal = validNext.some(
              (m) =>
                m.from === move.from &&
                m.to === move.to &&
                m.die === move.die &&
                m.hit === move.hit
            );
            expect(isStepLegal).toBe(true);

            stepBoard = applySingleMove(stepBoard, currentPlayer, move);
            assertBoardInvariants(stepBoard);
            const idx = rem.indexOf(move.die);
            expect(idx).toBeGreaterThanOrEqual(0);
            rem.splice(idx, 1);
          }

          board = stepBoard;
          assertBoardInvariants(board);
        }

        winner = checkWinner(board);
        if (winner) {
          if (winner.winner === 'white') whiteWins++;
          else blackWins++;
          if (winner.isMars) {
            marsCount++;
            expect(winner.points).toBe(2);
          } else {
            expect(winner.points).toBe(1);
          }
          break;
        }

        currentPlayer = currentPlayer === 'white' ? 'black' : 'white';
        turnDice = rollDicePair(dieRoll);
      }
    }

    expect(whiteWins + blackWins).toBe(TOTAL_GAMES);
    expect(whiteWins).toBeGreaterThan(200);
    expect(blackWins).toBeGreaterThan(200);
    expect(geleCount).toBeGreaterThan(0);
    expect(marsCount).toBeGreaterThan(0);
    expect(totalTurns).toBeGreaterThan(TOTAL_GAMES * 10);
  }, 180000);

  it('Zor seviye (Expectiminimax) ve CSPRNG ile 10 tam oyun hatasız tamamlanır', () => {
    for (let g = 0; g < 10; g++) {
      let board = createInitialBoard();
      const opening = rollOpeningDice();
      let currentPlayer: Player = opening.winner;
      let turnDice: [number, number] = opening.openingDice;
      let turns = 0;

      while (!checkWinner(board)) {
        turns++;
        expect(turns).toBeLessThan(400);
        const diff: Difficulty = currentPlayer === 'black' ? 'hard' : 'medium';
        const chosen = chooseBestTurnSequence(board, currentPlayer, turnDice, diff);
        if (chosen) {
          for (const m of chosen.moves) {
            board = applySingleMove(board, currentPlayer, m);
            assertBoardInvariants(board);
          }
        }
        currentPlayer = currentPlayer === 'white' ? 'black' : 'white';
        turnDice = rollDicePair();
      }
    }
  }, 60000);
});
