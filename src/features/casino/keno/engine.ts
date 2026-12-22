// 尋寶（簡易版 Keno）核心邏輯。
// 地圖 20 格（4×5），玩家挑 5 格，系統開出 5 格寶藏。
// 命中數 → 賠率（含本金）。
import crypto from "crypto";

export const BOARD_SIZE = 20;
export const PICK_COUNT = 5;
export const TREASURE_COUNT = 5;

// 賠率表（multiplier 含本金）：index = 命中數
export const DEFAULT_PAYTABLE = [0, 0, 2, 4, 20, 400];

/** cancelled = 玩家在選號階段按取消退款 */
export type KenoResult = "win" | "loss" | "cancelled";

export interface KenoState {
  bet: number;
  boardSize: number;
  pickCount: number;
  treasureCount: number;
  /** 開局就抽好的寶藏位置（1-based） */
  treasures: number[];
  /** 玩家選的格子（1-based） */
  picks: number[];
  /** index = 命中數的賠率表（含本金） */
  paytable: number[];
  status: "selecting" | "settled" | "cancelled";
  hitCount: number;
  multiplier: number;
  payout: number;
  result: KenoResult | null;
}

function sampleWithoutReplacement(pool: number[], n: number): number[] {
  const arr = pool.slice();
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = crypto.randomInt(arr.length);
    out.push(arr[r]);
    arr.splice(r, 1);
  }
  return out;
}

function range1To(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i + 1);
}

export function newGame({
  bet,
  paytable,
}: {
  bet: number;
  paytable?: number[];
}): KenoState {
  const treasures = sampleWithoutReplacement(range1To(BOARD_SIZE), TREASURE_COUNT);
  return {
    bet,
    boardSize: BOARD_SIZE,
    pickCount: PICK_COUNT,
    treasureCount: TREASURE_COUNT,
    treasures,
    picks: [],
    paytable:
      paytable && paytable.length === PICK_COUNT + 1
        ? paytable.slice()
        : DEFAULT_PAYTABLE.slice(),
    status: "selecting",
    hitCount: 0,
    multiplier: 0,
    payout: 0,
    result: null,
  };
}

export function togglePick(state: KenoState, tile: number): KenoState {
  if (state.status !== "selecting") return state;
  if (!Number.isInteger(tile) || tile < 1 || tile > state.boardSize) return state;
  const idx = state.picks.indexOf(tile);
  if (idx >= 0) {
    const picks = state.picks.slice();
    picks.splice(idx, 1);
    return { ...state, picks };
  }
  if (state.picks.length >= state.pickCount) return state;
  return { ...state, picks: [...state.picks, tile] };
}

export function quickPick(state: KenoState): KenoState {
  if (state.status !== "selecting") return state;
  const picks = sampleWithoutReplacement(range1To(state.boardSize), state.pickCount);
  return { ...state, picks };
}

export function clearPicks(state: KenoState): KenoState {
  if (state.status !== "selecting") return state;
  return { ...state, picks: [] };
}

export function reveal(state: KenoState): KenoState {
  if (state.status !== "selecting") return state;
  if (state.picks.length !== state.pickCount) return state;
  const treasureSet = new Set(state.treasures);
  const hitCount = state.picks.reduce((acc, p) => acc + (treasureSet.has(p) ? 1 : 0), 0);
  const multiplier = state.paytable[hitCount] ?? 0;
  const payout = multiplier > 0 ? Math.floor(state.bet * multiplier) : 0;
  return {
    ...state,
    status: "settled",
    hitCount,
    multiplier,
    payout,
    result: payout > 0 ? "win" : "loss",
  };
}

export function cancel(state: KenoState): KenoState {
  if (state.status !== "selecting") return state;
  return { ...state, status: "cancelled", result: "cancelled", payout: 0 };
}
