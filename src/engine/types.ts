export type Player = 'white' | 'black';

export type MoveOrigin = number | 'bar';
export type MoveDestination = number | 'off';

export interface BoardState {
  /** 24 points (index 0..23). Positive = white checkers, negative = black checkers. */
  points: number[];
  bar: {
    white: number;
    black: number;
  };
  borneOff: {
    white: number;
    black: number;
  };
}

export interface SingleMove {
  from: MoveOrigin;
  to: MoveDestination;
  die: number;
  hit: boolean;
}

export interface TurnMoveSequence {
  moves: SingleMove[];
  usedDice: number[];
  resultBoard: BoardState;
}

export interface ComboTarget {
  to: MoveDestination;
  steps: SingleMove[];
  totalDice: number[];
  hasHit: boolean;
}

export type Difficulty = 'easy' | 'medium' | 'hard';

export type TurnPhase =
  | 'OPENING_ROLL'
  | 'IDLE_WAIT_ROLL'
  | 'DICE_ANIMATING'
  | 'NO_MOVES_GELE'
  | 'PLAYER_MOVING'
  | 'TURN_CONFIRM'
  | 'AI_THINKING'
  | 'AI_ANIMATING'
  | 'GAME_OVER';

export interface GameSettings {
  soundEnabled: boolean;
  hapticsEnabled: boolean;
  autoEndTurn: boolean;
  matchTarget: 1 | 3 | 5 | 7;
}

export interface MatchStats {
  gamesPlayed: number;
  wins: number;
  losses: number;
  marsWins: number;
  marsLosses: number;
  matchesWon: number;
}

export interface WinResult {
  winner: Player;
  points: 1 | 2;
  isMars: boolean;
}
