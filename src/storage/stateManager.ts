import type {
  BoardState,
  Difficulty,
  GameSettings,
  MatchStats,
  Player,
  TurnPhase,
} from '../engine/types';

const STORAGE_KEY = 'turk_tavlasi_state_v1';

export interface PersistedMatchState {
  board: BoardState;
  phase: TurnPhase;
  currentTurn: Player;
  dice: [number, number] | null;
  remainingDice: number[];
  score: { white: number; black: number };
  handNumber: number;
  previousHandWinner: Player | null;
  difficulty: Difficulty;
  settings: GameSettings;
  stats: MatchStats;
}

export const DEFAULT_SETTINGS: GameSettings = {
  soundEnabled: true,
  hapticsEnabled: true,
  autoEndTurn: false,
  matchTarget: 5,
};

export const DEFAULT_STATS: MatchStats = {
  gamesPlayed: 0,
  wins: 0,
  losses: 0,
  marsWins: 0,
  marsLosses: 0,
  matchesWon: 0,
};

export function loadPersistedState(): PersistedMatchState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedMatchState>;
    if (
      !parsed ||
      !parsed.board ||
      !Array.isArray(parsed.board.points) ||
      parsed.board.points.length !== 24
    ) {
      return null;
    }

    return {
      board: parsed.board,
      phase: parsed.phase ?? 'OPENING_ROLL',
      currentTurn: parsed.currentTurn ?? 'white',
      dice: parsed.dice ?? null,
      remainingDice: Array.isArray(parsed.remainingDice) ? parsed.remainingDice : [],
      score: parsed.score ?? { white: 0, black: 0 },
      handNumber: parsed.handNumber ?? 1,
      previousHandWinner: parsed.previousHandWinner ?? null,
      difficulty: parsed.difficulty ?? 'medium',
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
      stats: { ...DEFAULT_STATS, ...(parsed.stats ?? {}) },
    };
  } catch {
    return null;
  }
}

export function savePersistedState(state: PersistedMatchState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota / private browsing errors
  }
}
