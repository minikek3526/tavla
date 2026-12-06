import { chooseBestTurnSequence } from './ai';
import type { BoardState, Difficulty, Player, TurnMoveSequence } from './types';

export interface AIWorkerRequest {
  id: number;
  board: BoardState;
  player: Player;
  dice: [number, number];
  difficulty: Difficulty;
}

export interface AIWorkerResponse {
  id: number;
  sequence: TurnMoveSequence | null;
}

self.addEventListener('message', (event: MessageEvent<AIWorkerRequest>) => {
  const { id, board, player, dice, difficulty } = event.data;
  const sequence = chooseBestTurnSequence(board, player, dice, difficulty);
  const response: AIWorkerResponse = { id, sequence };
  self.postMessage(response);
});
