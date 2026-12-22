// 踩地雷（Mines）核心引擎：純函數，不接觸 DB / Discord。
//
// 規則：
//   - 一塊 N 格的盤面（預設 5×4 = 20 格），其中 M 格藏地雷（玩家自選 M）。
//   - 玩家逐格翻：翻到安全格（💎）→ 倍率累積、可繼續翻或收手；翻到地雷（💣）→ 整局失敗。
//   - 收手（Cash Out）→ 帶走 bet × 當前倍率（含本金）。
//   - 至少翻過 1 格才能收手（避免無風險套利）。
//   - 翻完所有安全格 → 強制結算為 win（封頂大獎）。
//
// 倍率（翻開 k 個安全格後）：
//   公平倍率 = Π_{i=0}^{k-1} (N-i)/(N-M-i)   ← 連續 k 次都避開地雷的機率倒數
//   顯示倍率 = floor2( 公平倍率 × (1 - houseEdge) )
//
// Provably-fair 風格：開局時就把地雷位置抽好存進 state.mineSet，
// 玩家每格選擇都是對既定佈局的揭曉。

/** 結算結果；cashout = 玩家主動收手，win = 翻完所有安全格 */
export type MinesResult = "cashout" | "win" | "lose";

export interface MinesState {
  bet: number;
  status: "playing" | "settled";
  cols: number;
  rows: number;
  /** 總格數 = cols × rows */
  n: number;
  /** 地雷數 */
  mines: number;
  /** 開局就抽好的地雷位置（provably-fair） */
  mineSet: number[];
  /** 已翻開的安全格 */
  revealed: number[];
  /** 失敗時踩到的格子 */
  hitTile: number | null;
  multiplier: number;
  houseEdge: number;
  result: MinesResult | null;
  /** 最終派彩（含本金）；輸 = 0 */
  payout: number;
}

export const DEFAULT_HOUSE_EDGE = 0.02;
export const DEFAULT_COLS = 5;
export const DEFAULT_ROWS = 4;
export const DEFAULT_MINES = 3;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
export function floor2(n: number): number {
  return Math.floor(n * 100) / 100;
}

// 在 [0, N) 中隨機挑 M 個不重複位置當地雷。
function pickMines(
  n: number,
  m: number,
  rng: () => number = Math.random
): number[] {
  const pool: number[] = [];
  for (let i = 0; i < n; i += 1) pool.push(i);
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, m).sort((a, b) => a - b);
}

// 翻開 k 個安全格後的累積倍率。
export function calcMultiplier(
  n: number,
  m: number,
  k: number,
  houseEdge = DEFAULT_HOUSE_EDGE
): number {
  if (k <= 0) return 1;
  const edge = Math.max(0, Math.min(0.5, houseEdge));
  let mult = 1;
  for (let i = 0; i < k; i += 1) {
    mult *= (n - i) / (n - m - i);
  }
  return floor2(mult * (1 - edge));
}

export function startGame({
  bet,
  mines = DEFAULT_MINES,
  cols = DEFAULT_COLS,
  rows = DEFAULT_ROWS,
  houseEdge = DEFAULT_HOUSE_EDGE,
  rng = Math.random,
}: {
  bet: number;
  mines?: number;
  cols?: number;
  rows?: number;
  houseEdge?: number;
  rng?: () => number;
}): MinesState {
  const n = cols * rows;
  const m = Math.max(1, Math.min(n - 1, mines));
  return {
    bet,
    status: "playing",
    cols,
    rows,
    n,
    mines: m,
    mineSet: pickMines(n, m, rng),
    revealed: [],
    hitTile: null,
    multiplier: 1,
    houseEdge,
    result: null,
    payout: 0,
  };
}

export function isMine(state: MinesState, tile: number): boolean {
  return state.mineSet.includes(tile);
}

// 玩家翻一格。
export function reveal(state: MinesState, tile: number): MinesState {
  if (state.status !== "playing") return state;
  if (!Number.isInteger(tile) || tile < 0 || tile >= state.n) return state;
  if (state.revealed.includes(tile)) return state;

  if (isMine(state, tile)) {
    return finalize({ ...state, hitTile: tile }, "lose", 0);
  }

  const revealed = [...state.revealed, tile];
  const multiplier = calcMultiplier(
    state.n,
    state.mines,
    revealed.length,
    state.houseEdge
  );
  const next = { ...state, revealed, multiplier };

  // 翻完所有安全格 → 封頂大獎
  if (revealed.length >= state.n - state.mines) {
    return finalize(next, "win", floorPayout(state.bet, multiplier));
  }
  return next;
}

// 玩家收手。
export function cashOut(state: MinesState): MinesState {
  if (state.status !== "playing") return state;
  if (state.revealed.length <= 0) return state;
  return finalize(state, "cashout", floorPayout(state.bet, state.multiplier));
}

function floorPayout(bet: number, multiplier: number): number {
  return Math.floor(bet * multiplier + 1e-9);
}

function finalize(
  state: MinesState,
  result: MinesResult,
  payout: number
): MinesState {
  return { ...state, status: "settled", result, payout };
}

// 下一格翻對時的倍率（給按鈕預覽用）。
// 參數只收用得到的欄位，renderer 拿 doc（status / result 比引擎寬）進來才不用轉型。
export function nextMultiplier(
  state: Pick<MinesState, "n" | "mines" | "revealed" | "houseEdge">
): number {
  return calcMultiplier(
    state.n,
    state.mines,
    state.revealed.length + 1,
    state.houseEdge
  );
}

