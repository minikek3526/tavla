import { describe, expect, it } from 'vitest';
import { chooseBestTurnSequence, evaluateBoard } from '../src/engine/ai';
import {
  assertBoardInvariants,
  checkWinner,
  createInitialBoard,
  getPipCount,
} from '../src/engine/board';
import {
  generateLegalTurnSequences,
  getLegalNextSingleMoves,
  getReachableTargetsForSource,
  getTurnConstraints,
} from '../src/engine/moveGenerator';
import { rollOpeningDice, rollSingleDie } from '../src/engine/rng';
import type { BoardState } from '../src/engine/types';

function emptyBoard(): BoardState {
  return {
    points: new Array<number>(24).fill(0),
    bar: { white: 0, black: 0 },
    borneOff: { white: 0, black: 0 },
  };
}

describe('Klasik Türk Tavlası Kural Motoru', () => {
  it('başlangıç tahtası 15+15 pul ve 167 pip invariantını sağlar', () => {
    const board = createInitialBoard();
    assertBoardInvariants(board);
    expect(getPipCount(board, 'white')).toBe(167);
    expect(getPipCount(board, 'black')).toBe(167);
    expect(board.points[23]).toBe(2);
    expect(board.points[12]).toBe(5);
    expect(board.points[7]).toBe(3);
    expect(board.points[5]).toBe(5);
    expect(board.points[0]).toBe(-2);
    expect(board.points[11]).toBe(-5);
    expect(board.points[16]).toBe(-3);
    expect(board.points[18]).toBe(-5);
  });

  it('CSPRNG tek zar [1..6] aralığında adil dağılım üretir', () => {
    const counts = new Array(7).fill(0);
    for (let i = 0; i < 6000; i++) {
      const d = rollSingleDie();
      expect(d).toBeGreaterThanOrEqual(1);
      expect(d).toBeLessThanOrEqual(6);
      expect(Number.isInteger(d)).toBe(true);
      counts[d]++;
    }
    for (let face = 1; face <= 6; face++) {
      expect(counts[face]).toBeGreaterThan(750);
      expect(counts[face]).toBeLessThan(1250);
    }
  });

  it('açılış zarı eşit geldiğinde tekrar atar ve kazanan iki zarla başlar', () => {
    const seq = [3, 3, 5, 5, 2, 6];
    let idx = 0;
    const result = rollOpeningDice(() => seq[idx++]);
    expect(result.attempts).toHaveLength(3);
    expect(result.whiteDie).toBe(2);
    expect(result.blackDie).toBe(6);
    expect(result.winner).toBe('black');
    expect(result.openingDice).toEqual([2, 6]);
  });

  it('Bar önceliği: kırık pul varken tahtadaki başka pul oynanamaz', () => {
    const board = emptyBoard();
    board.bar.white = 1;
    board.points[10] = 14;
    // Block entry for die 6 (point 18), leave die 3 (point 21) with 1 black blot
    board.points[18] = -2;
    board.points[21] = -1;
    board.points[0] = -12;
    assertBoardInvariants(board);

    const nextMoves = getLegalNextSingleMoves(board, 'white', [6, 3]);
    expect(nextMoves).toEqual([{ from: 'bar', to: 21, die: 3, hit: true }]);
  });

  it('çift zarda 4 hamle ve tek pulda kombo hedefler üretir', () => {
    const board = emptyBoard();
    board.points[20] = 1;
    board.points[0] = 14;
    board.points[23] = -15;
    assertBoardInvariants(board);

    const targets = getReachableTargetsForSource(board, 'white', [3, 3, 3, 3], 20);
    const dests = targets.map((t) => t.to).sort((a, b) => Number(a) - Number(b));
    expect(dests).toEqual([8, 11, 14, 17]);
    const fourJump = targets.find((t) => t.to === 8);
    expect(fourJump?.steps).toHaveLength(4);
    expect(fourJump?.totalDice).toEqual([3, 3, 3, 3]);
  });

  it('zorunlu tam zar kuralı: küçük zar oynanınca büyük zar kilitleniyorsa o ilk hamle yasaktır', () => {
    const board = emptyBoard();
    // White has 1 checker at 6-pt (index 5), 1 at 5-pt (index 4), 13 at 1-pt (index 0).
    // Black blocks 3-pt (index 2) and 2-pt (index 1).
    // With dice [5, 2]:
    // - Playing 5 first (5->0) locks out 2 (4->2 blocked, 0 cannot bear off while 4 has a checker).
    // - Playing 2 first (5->3) allows 4->off with 5! So ONLY 5->3 (die 2) is legal.
    board.points[5] = 1;
    board.points[4] = 1;
    board.points[0] = 13;
    board.points[2] = -2;
    board.points[1] = -2;
    board.points[23] = -11;
    assertBoardInvariants(board);

    const legalNext = getLegalNextSingleMoves(board, 'white', [5, 2]);
    // Playing 5->0 (die 5) would lock out die 2! So 5->0 MUST NOT be legal;
    // only 5->3 (die 2) or 4->off (exact 5, leaving 5->3) keep both dice playable.
    expect(legalNext.some((m) => m.from === 5 && m.to === 0 && m.die === 5)).toBe(false);
    expect(legalNext.some((m) => m.from === 5 && m.to === 3 && m.die === 2)).toBe(true);

    const seqs = generateLegalTurnSequences(board, 'white', [5, 2]);
    expect(seqs.every((s) => s.usedDice.length === 2)).toBe(true);
    expect(
      seqs.some((s) => s.moves[0].from === 5 && s.moves[0].to === 0)
    ).toBe(false);
  });

  it('zorunlu büyük zar kuralı: sadece 1 zar oynanabiliyorsa büyük zar zorunludur', () => {
    const board = emptyBoard();
    board.points[10] = 1;
    board.points[0] = 14;
    // Block point 1 (10-6-3 = 1) so only ONE die can be played from point 10
    board.points[1] = -2;
    board.points[23] = -13;
    assertBoardInvariants(board);

    const constraints = getTurnConstraints(board, 'white', [6, 3]);
    expect(constraints.maxDice).toBe(1);
    expect(constraints.forcedSingleDie).toBe(6);

    const legalNext = getLegalNextSingleMoves(board, 'white', [6, 3]);
    expect(legalNext).toEqual([{ from: 10, to: 4, die: 6, hit: false }]);
  });

  it('pul toplama arka hane önceliği: 4 hanesi boş ama 5 doluysa 3 hanesinden 4 ile pul toplanamaz', () => {
    const board = emptyBoard();
    board.points[4] = 2; // 5-point (dist 5)
    board.points[2] = 2; // 3-point (dist 3)
    board.points[0] = 11;
    board.points[23] = -15;
    assertBoardInvariants(board);

    const legal4 = getLegalNextSingleMoves(board, 'white', [4, 1]);
    const bearOffWith4 = legal4.filter((m) => m.to === 'off' && m.die === 4);
    expect(bearOffWith4).toHaveLength(0);
    expect(legal4.some((m) => m.from === 4 && m.to === 0 && m.die === 4)).toBe(true);
  });

  it('arka haneler boşsa büyük zarla en gerideki haneden pul toplanabilir', () => {
    const board = emptyBoard();
    board.points[2] = 1; // dist 3
    board.points[0] = 14; // dist 1
    board.points[23] = -15;
    assertBoardInvariants(board);

    const legal = getLegalNextSingleMoves(board, 'white', [5, 1]);
    expect(legal.some((m) => m.from === 2 && m.to === 'off' && m.die === 5)).toBe(true);
    // Point 0 cannot bear off with 5 while point 2 still has a checker
    expect(legal.some((m) => m.from === 0 && m.to === 'off' && m.die === 5)).toBe(false);
  });

  it('Gele durumu: tüm giriş kapıları kapalıyken boş hamle listesi döner', () => {
    const board = emptyBoard();
    board.bar.white = 1;
    board.points[0] = 14;
    // Black closes all 6 home points (18..23)
    for (let i = 18; i <= 23; i++) {
      board.points[i] = i === 23 ? -5 : -2;
    }
    assertBoardInvariants(board);

    expect(generateLegalTurnSequences(board, 'white', [6, 4])).toEqual([]);
    expect(getTurnConstraints(board, 'white', [6, 4]).maxDice).toBe(0);
  });

  it('Mars kontrolü: rakip hiç pul toplamamışsa 2 puan, toplamışsa 1 puan verir', () => {
    const marsBoard = emptyBoard();
    marsBoard.borneOff.white = 15;
    marsBoard.points[23] = -15;
    assertBoardInvariants(marsBoard);
    expect(checkWinner(marsBoard)).toEqual({ winner: 'white', points: 2, isMars: true });

    const normalBoard = emptyBoard();
    normalBoard.borneOff.black = 15;
    normalBoard.borneOff.white = 1;
    normalBoard.points[0] = 14;
    assertBoardInvariants(normalBoard);
    expect(checkWinner(normalBoard)).toEqual({ winner: 'black', points: 1, isMars: false });
  });

  it('Yapay Zeka (Orta & Zor) yasal hamle üretir ve Expectiminimax açık pulu vurmayı değerlendirir', () => {
    const board = createInitialBoard();
    const seqMed = chooseBestTurnSequence(board, 'black', [6, 1], 'medium');
    const seqHard = chooseBestTurnSequence(board, 'black', [6, 1], 'hard');
    expect(seqMed).not.toBeNull();
    expect(seqHard).not.toBeNull();
    assertBoardInvariants(seqMed!.resultBoard);
    assertBoardInvariants(seqHard!.resultBoard);
    // Classic 6-1 opening makes 7-point (point 6 in 0-indexed for black: 0->6, 11->12? Wait: 0+6=6? Black 11->17 (6), 16->17 (1) = makes bar point 17!)
    expect(evaluateBoard(seqHard!.resultBoard, 'black')).toBeGreaterThan(
      evaluateBoard(board, 'black')
    );
  });

  it('AI bar-entry tehditi: rakip bardayken kendi evindeki açık pulu rakip evindekinden daha riskli değerlendirir', () => {
    const exposedBoard = emptyBoard();
    exposedBoard.bar.black = 1;
    exposedBoard.points[3] = 1; // White blot in black's bar-entry zone (0..5)
    exposedBoard.points[0] = 14;
    exposedBoard.points[23] = -14;

    const safeBoard = emptyBoard();
    safeBoard.bar.black = 1;
    safeBoard.points[3] = 2; // Made point in black's entry zone
    safeBoard.points[0] = 13;
    safeBoard.points[23] = -14;
    // Also place a blot far outside black's bar-entry zone? Actually compare two blots:
    // Blot at point 3 (black enters on 0..5 with die 4) vs blot at point 18 (unreachable from bar)
    const blotAt18Board = emptyBoard();
    blotAt18Board.bar.black = 1;
    blotAt18Board.points[18] = 1; // Unreachable from bar for black (black enters 0..5)
    blotAt18Board.points[0] = 14;
    blotAt18Board.points[23] = -14;

    // Note: blotAt18Board has higher pip count for white, so let's compare equal-pip or check black's perspective:
    // Better: compare black's blot at 20 (white enters 18..23) vs black's blot at 15 (same pip diff? Let's hold pip equal!)
    const whiteBarExposed = emptyBoard();
    whiteBarExposed.bar.white = 1;
    whiteBarExposed.points[23] = 14;
    whiteBarExposed.points[21] = -1; // Black blot in white's entry zone (dist 3 from bar)
    whiteBarExposed.points[19] = -2;
    whiteBarExposed.points[18] = -12;

    const whiteBarUnreachable = emptyBoard();
    whiteBarUnreachable.bar.white = 1;
    whiteBarUnreachable.points[23] = 14;
    whiteBarUnreachable.points[16] = -1; // Black blot outside white's entry zone (even higher pip, yet NOT hit from bar!)
    whiteBarUnreachable.points[19] = -2;
    whiteBarUnreachable.points[18] = -12;

    // Even though point 21 is closer to home (lower pip) than point 16, it is directly exposed to white's bar entry!
    expect(evaluateBoard(whiteBarExposed, 'black')).toBeLessThan(
      evaluateBoard(whiteBarUnreachable, 'black')
    );
  });

  it('Kombo hedef üretici: ev dışından eve girip toplamayı ve 2 kırık pulda bara önceliği doğru yönetir', () => {
    // 1. Enter home and bear off in one combo [3, 5] from point 7 -> 4 -> off
    const comboOffBoard = emptyBoard();
    comboOffBoard.points[7] = 1;
    comboOffBoard.points[0] = 14;
    comboOffBoard.points[23] = -15;
    assertBoardInvariants(comboOffBoard);

    const targets = getReachableTargetsForSource(comboOffBoard, 'white', [3, 5], 7);
    const offTarget = targets.find((t) => t.to === 'off');
    expect(offTarget).toBeDefined();
    expect(offTarget!.totalDice).toEqual([3, 5]);
    expect(offTarget!.steps).toHaveLength(2);

    // 2. With 2 checkers on bar, combo must NOT advance an entered checker before 2nd bar checker enters
    const twoBarBoard = emptyBoard();
    twoBarBoard.bar.white = 2;
    twoBarBoard.points[0] = 13;
    twoBarBoard.points[23] = -15;
    assertBoardInvariants(twoBarBoard);

    const barTargets = getReachableTargetsForSource(twoBarBoard, 'white', [5, 2], 'bar');
    expect(barTargets.map((t) => t.to).sort((a, b) => Number(a) - Number(b))).toEqual([19, 22]);
    expect(barTargets.every((t) => t.steps.length === 1)).toBe(true);
  });
});
