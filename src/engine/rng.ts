import type { Player } from './types';

const UINT32_MAX_PLUS_1 = 0x100000000;
const DIE_SIDES = 6;
const REJECTION_LIMIT = Math.floor(UINT32_MAX_PLUS_1 / DIE_SIDES) * DIE_SIDES;

export type DieRollFn = () => number;

/**
 * CSPRNG single die roll [1..6] using rejection sampling to eliminate modulo bias.
 */
export function rollSingleDie(): number {
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    const val = buf[0];
    if (val < REJECTION_LIMIT) {
      return (val % DIE_SIDES) + 1;
    }
  }
}

export function rollDicePair(rollFn: DieRollFn = rollSingleDie): [number, number] {
  return [rollFn(), rollFn()];
}

export interface OpeningRollPair {
  whiteDie: number;
  blackDie: number;
}

export interface OpeningRollResult {
  whiteDie: number;
  blackDie: number;
  winner: Player;
  /** Center dice used by the opening winner: [winnerDie, loserDie] or [whiteDie, blackDie]. */
  openingDice: [number, number];
  /** Full history of opening attempts (includes any tied attempts). */
  attempts: OpeningRollPair[];
}

/**
 * Classic Turkish Tavla opening roll:
 * Each side rolls 1 die. On tie, both re-roll until unequal.
 * The winner starts immediately using those two rolled dice.
 */
export function rollOpeningDice(rollFn: DieRollFn = rollSingleDie): OpeningRollResult {
  const attempts: OpeningRollPair[] = [];
  let safety = 0;
  while (safety++ < 1000) {
    const whiteDie = rollFn();
    const blackDie = rollFn();
    attempts.push({ whiteDie, blackDie });
    if (whiteDie !== blackDie) {
      const winner: Player = whiteDie > blackDie ? 'white' : 'black';
      return {
        whiteDie,
        blackDie,
        winner,
        openingDice: [whiteDie, blackDie],
        attempts,
      };
    }
  }
  // Unreachable under any fair RNG, safe deterministic fallback
  return {
    whiteDie: 6,
    blackDie: 1,
    winner: 'white',
    openingDice: [6, 1],
    attempts,
  };
}
