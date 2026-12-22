// Crash / 火箭 核心引擎：純函數，不接觸 DB / Discord。
//
// 互動式版本：
//   - 玩家下注後遊戲進入 "playing" 狀態，倍率隨時間上升直到 bust。
//   - 玩家可隨時按「收手」鎖定當前倍率派彩；按晚了就跟著爆炸。
//   - 也可預設自動收手倍率，達到後系統自動結算。
//
// Bust 抽法（provably-fair 風格）：
//   r ~ Uniform(0, 1)
//   若 r < houseEdge → bust = 1.00x（直接爆炸，發射瞬間就爆）
//   否則 bust = (1 - houseEdge) / (1 - r)，再 floor 至兩位小數
//
// 倍率成長函數：
//   每一局都用同一個固定成長率 k：m(t) = exp(k × t_sec)，到 bust 時這局爆炸。
//   遊戲時長 = ln(bust) / k，所以 bust 越大局越久。但「升空速度」對所有局都
//   一模一樣，玩家沒法從「火箭爬得快不快」反推這局 bust 拿來抓低風險收手。

export const DEFAULT_HOUSE_EDGE = 0.1;
export const MIN_AUTOCASHOUT = 1.5;
export const MAX_AUTOCASHOUT = 1_000_000;

/** cashout = 玩家（或自動收手）在爆炸前鎖定倍率 */
export type CrashResult = "cashout" | "crashed";

/**
 * 時間欄位在開局當下是 epoch ms、存進 DB 之後是 Date，兩種都會被讀取端拿去算倍率，
 * 所以型別上兩種都收，進到算式前一律先過 `msOf()`。
 * （`now - state.startedAt` 在 JS 裡對 Date 也能算，所以這個差異一直沒被發現。）
 */
export type EpochOrDate = number | Date;

/** 一局的固定參數。時間欄位的型別外包給 T：引擎用 epoch ms、DB 用 Date。 */
export interface CrashCore<T extends EpochOrDate> {
  bet: number;
  /** 自動收手目標倍率；null = 全程手動 */
  autocashout: number | null;
  houseEdge: number;
  /** 本局爆炸倍率（開局就抽好） */
  bust: number;
  durationMs: number;
  /** 每秒對數倍率成長率 */
  growthRate: number;
  startedAt: T;
  bustAt: T;
  autocashoutAt: T | null;
  payout: number;
}

/**
 * 結算狀態。`cashoutAt` 與 `result` 是同進同出的：只有收手才有鎖定倍率。
 * 寫成聯集（而不是 `cashoutAt: number | null`）才能讓 `result === "cashout"`
 * 的分支直接拿到 number，呼叫端不必補一個會改掉語意的 `?? 0`。
 */
export type CrashSettlement =
  | { status: "playing"; result: null; cashoutAt: null }
  | { status: "settled"; result: "cashout"; cashoutAt: number }
  | { status: "settled"; result: "crashed"; cashoutAt: null };

export type CrashState = CrashCore<EpochOrDate> & CrashSettlement;

/** 已結算的局（收手或爆炸）。寫回 DB 的那幾個欄位就不會再帶 null 的 result。 */
export type CrashSettled = CrashCore<EpochOrDate> &
  Extract<CrashSettlement, { status: "settled" }>;

/** 存進 DB 之後的形狀：時間欄位一律 Date。 */
export type CrashDocState = CrashCore<Date> & CrashSettlement;

/** 把 epoch ms / Date 正規化成 epoch ms。 */
export function msOf(t: EpochOrDate): number {
  return t instanceof Date ? t.getTime() : t;
}

// 固定升空速度（每秒對數倍率）。對 bust=2 約 4.6s 爆炸、bust=10 約 15.4s、
// bust=100 約 30.7s。任何 bust 看到的曲線斜率都相同，無法被「等等看升多快」破解。
export const GROWTH_RATE_PER_SEC = 0.15;

// 上限只是避免極端高 bust 拖太久卡 TTL；達上限的局 k 才會被擠快一點。
export const MAX_DURATION_MS = 60_000;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
export function floor2(n: number): number {
  return Math.floor(n * 100) / 100;
}

export function drawBust({
  houseEdge = DEFAULT_HOUSE_EDGE,
  rng = Math.random,
}: { houseEdge?: number; rng?: () => number } = {}): number {
  const edge = Math.max(0, Math.min(0.5, houseEdge));
  let r = rng();
  if (!Number.isFinite(r) || r <= 0) r = 1e-12;
  if (r >= 1) r = 1 - 1e-12;
  if (r < edge) return 1.0;
  const raw = (1 - edge) / (1 - r);
  return Math.max(1.0, floor2(raw));
}

// 固定升空速度 → 局長就是 ln(bust)/k。低 bust 自然秒爆（給不出反應時間），
// 高 bust 自然撐久（給玩家慢慢看）。MAX 是安全閥，免得極端高 bust 卡 TTL。
export function bustDurationMs(bust: number): number {
  if (bust <= 1) return 0;
  const ms = Math.ceil((Math.log(bust) / GROWTH_RATE_PER_SEC) * 1000);
  return Math.min(MAX_DURATION_MS, ms);
}

// 一般情況回固定 k；只有當 durationMs 被 MAX 截斷時才需要把 k 重新算。
export function growthRateFor(bust: number, durationMs: number): number {
  if (bust <= 1) return 0;
  const climbMs = Math.max(1, durationMs);
  return Math.log(bust) / (climbMs / 1000);
}

export function clampAutocashout(x: unknown): number | null {
  if (typeof x !== "number" || !Number.isFinite(x)) return null;
  if (x < MIN_AUTOCASHOUT) return MIN_AUTOCASHOUT;
  if (x > MAX_AUTOCASHOUT) return MAX_AUTOCASHOUT;
  return round2(x);
}

export function startGame({
  bet,
  autocashout = null,
  houseEdge = DEFAULT_HOUSE_EDGE,
  rng = Math.random,
  now = Date.now(),
}: {
  bet: number;
  autocashout?: number | null;
  houseEdge?: number;
  rng?: () => number;
  now?: number;
}): CrashState {
  const target = autocashout != null ? clampAutocashout(autocashout) : null;
  const bust = drawBust({ houseEdge, rng });
  // bust=1 的直接爆炸局：發射瞬間就爆，玩家沒有任何反應時間。
  const durationMs = bust <= 1 ? 0 : bustDurationMs(bust);
  const k = growthRateFor(bust, durationMs);
  const autocashoutAt =
    target != null && k > 0
      ? Math.min(
          now + durationMs,
          now + Math.ceil((Math.log(target) / k) * 1000),
        )
      : null;
  return {
    bet,
    autocashout: target,
    houseEdge,
    bust,
    durationMs,
    growthRate: k,
    startedAt: now,
    bustAt: now + durationMs,
    autocashoutAt,
    status: "playing" as const,
    cashoutAt: null,
    result: null,
    payout: 0,
  };
}

// 在 `now` 時間點玩家手上看到的倍率（floor 至兩位小數）。
export function multiplierAt(state: CrashState, now = Date.now()): number {
  const elapsedMs = Math.max(0, now - msOf(state.startedAt));
  if (state.growthRate <= 0) return 1.0;
  const climbSec = elapsedMs / 1000;
  const m = Math.exp(state.growthRate * climbSec);
  // 飛行中倍率不能超過 bust（時間還沒到的話）
  const capped = Math.min(m, state.bust);
  return Math.max(1.0, floor2(capped));
}

// 嘗試手動收手。若已過 bust 時間則 null（call site 用 DB CAS 才是真正的鎖定）。
export function settleCashout(state: CrashState, now = Date.now()): CrashSettled | null {
  if (state.status !== "playing") return null;
  if (now >= msOf(state.bustAt)) return null;
  const m = multiplierAt(state, now);
  return {
    ...state,
    status: "settled" as const,
    result: "cashout" as const,
    cashoutAt: m,
    payout: Math.floor(state.bet * m + 1e-9),
  };
}

// 自動收手結算（系統定時 / 重啟修復都用同一條路徑）。
export function settleAutoCashout(state: CrashState): CrashSettled | null {
  if (state.status !== "playing") return null;
  if (state.autocashout == null) return null;
  const m = round2(state.autocashout);
  return {
    ...state,
    status: "settled" as const,
    result: "cashout" as const,
    cashoutAt: m,
    payout: Math.floor(state.bet * m + 1e-9),
  };
}

export function settleCrashed(state: CrashState): CrashSettled {
  return {
    ...state,
    status: "settled" as const,
    result: "crashed" as const,
    cashoutAt: null,
    payout: 0,
  };
}

// 給離線重啟用：以遊戲時間軸跑完一輪後該得到的結果。
//   有 autocashout 且 autocashoutAt < bustAt → 視為自動收手成功
//   否則 → 視為爆炸
export function settleRetroactive(state: CrashState): CrashSettled | null {
  if (
    state.autocashout != null &&
    state.autocashoutAt != null &&
    msOf(state.autocashoutAt) < msOf(state.bustAt)
  ) {
    return settleAutoCashout(state);
  }
  return settleCrashed(state);
}
