// 賓果 Bingo 核心邏輯（純函式，無 DB / 無 Discord 依賴）。
// 5×5 卡片，數字 1..75 依經典分欄（B:1-15 / I:16-30 / N:31-45 / G:46-60 / O:61-75），
// 正中央為 FREE（自動標記）。開出固定球數後計算連線數，連線數對應賠率倍率（含本金）。
import crypto from "crypto";

export const SIZE = 5;
export const CENTER = 2;

/** 一局的結果；0 線 = 輸 */
export type BingoResult = "win" | "loss";

export interface BingoRound {
  bet: number;
  ballsDrawn: number;
  /** card[row][col]，正中央是 0（FREE） */
  card: number[][];
  /** marks[row][col]，FREE 與被抽中的格子是 true */
  marks: boolean[][];
  drawn: number[];
  linesCompleted: number;
  multiplier: number;
  payout: number;
  result: BingoResult;
}

// 五欄的數字範圍（B I N G O）
export const COLUMN_RANGES: [number, number][] = [
  [1, 15],
  [16, 30],
  [31, 45],
  [46, 60],
  [61, 75],
];

// 預設開球數：經 Monte-Carlo 模擬使 RTP 落在 0.90~0.94。
export const DEFAULT_BALLS_DRAWN = 30;

// 賠率表（含本金），index = 完成的連線數（0..12）。
// 0 線 = 輸。經 500k 模擬，整體 RTP ≈ 0.92。
export const DEFAULT_LINE_PAYTABLE = [
  0, 5, 16, 85, 500, 3000, 10000, 20000, 30000, 40000, 50000, 75000, 100000,
];

function sampleWithoutReplacement(pool: number[], n: number): number[] {
  const arr = pool.slice();
  const out: number[] = [];
  for (let i = 0; i < n && arr.length > 0; i++) {
    const r = crypto.randomInt(arr.length);
    out.push(arr[r]);
    arr.splice(r, 1);
  }
  return out;
}

function rangeArray(lo: number, hi: number): number[] {
  const arr: number[] = [];
  for (let v = lo; v <= hi; v++) arr.push(v);
  return arr;
}

// 產生 5×5 卡片，card[row][col]，正中央為 0（代表 FREE）。
export function buildCard(): number[][] {
  const columns = COLUMN_RANGES.map(([lo, hi]) =>
    sampleWithoutReplacement(rangeArray(lo, hi), SIZE)
  );
  const card: number[][] = [];
  for (let r = 0; r < SIZE; r++) {
    const row: number[] = [];
    for (let c = 0; c < SIZE; c++) {
      row.push(r === CENTER && c === CENTER ? 0 : columns[c][r]);
    }
    card.push(row);
  }
  return card;
}

// 依抽出的球計算標記矩陣（FREE 與被抽中的格子為 true）。
export function buildMarks(card: number[][], drawnSet: Set<number>): boolean[][] {
  const marks: boolean[][] = [];
  for (let r = 0; r < SIZE; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < SIZE; c++) {
      if (r === CENTER && c === CENTER) row.push(true);
      else row.push(drawnSet.has(card[r][c]));
    }
    marks.push(row);
  }
  return marks;
}

// 計算完成的連線數：5 列 + 5 行 + 2 對角線 = 最多 12 條。
export function countLines(marks: boolean[][]): number {
  let lines = 0;
  for (let r = 0; r < SIZE; r++) {
    if (marks[r].every(Boolean)) lines++;
  }
  for (let c = 0; c < SIZE; c++) {
    let all = true;
    for (let r = 0; r < SIZE; r++) {
      if (!marks[r][c]) {
        all = false;
        break;
      }
    }
    if (all) lines++;
  }
  let diag1 = true;
  let diag2 = true;
  for (let i = 0; i < SIZE; i++) {
    if (!marks[i][i]) diag1 = false;
    if (!marks[i][SIZE - 1 - i]) diag2 = false;
  }
  if (diag1) lines++;
  if (diag2) lines++;
  return lines;
}

function resolvePaytable(paytable?: number[]): number[] {
  if (Array.isArray(paytable) && paytable.length >= 13) return paytable.slice();
  return DEFAULT_LINE_PAYTABLE.slice();
}

// 開一局並立即結算。回傳卡片、標記、抽球、連線數、倍率與賠付。
export function playRound({
  bet,
  ballsDrawn,
  linePaytable,
}: {
  bet: number;
  ballsDrawn?: number;
  linePaytable?: number[];
}): BingoRound {
  // 多一個 typeof 是為了窄化掉 undefined：Number.isInteger 不是型別守衛，
  // 但它對 undefined 本來就回 false，判斷結果不變。
  const balls =
    typeof ballsDrawn === "number" &&
    Number.isInteger(ballsDrawn) &&
    ballsDrawn > 0 &&
    ballsDrawn <= 75
      ? ballsDrawn
      : DEFAULT_BALLS_DRAWN;
  const paytable = resolvePaytable(linePaytable);

  const card = buildCard();
  const drawn = sampleWithoutReplacement(rangeArray(1, 75), balls);
  const drawnSet = new Set(drawn);
  const marks = buildMarks(card, drawnSet);
  const linesCompleted = countLines(marks);

  const multiplier = paytable[linesCompleted] ?? 0;
  const payout = multiplier > 0 ? Math.floor(bet * multiplier) : 0;

  return {
    bet,
    ballsDrawn: balls,
    card,
    marks,
    drawn,
    linesCompleted,
    multiplier,
    payout,
    result: payout > 0 ? "win" : "loss",
  };
}
