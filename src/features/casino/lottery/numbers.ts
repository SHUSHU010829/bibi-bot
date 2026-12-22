// 樂透號碼處理:挑選、驗證、比對。
// 使用 crypto.randomInt 確保開獎與隨機選號的隨機性。

import crypto from "crypto";

/** 第二區設定（威力彩式雙區） */
export interface LotterySpecialConfig {
  range: number;
  pickCount: number;
  label: string;
}

export interface LotteryTypeConfig {
  range: number;
  pickCount: number;
  label: string;
  emoji: string;
  special?: LotterySpecialConfig;
}

/** 內建玩法的 key。listLotteryTypes() 回傳的就是這些。 */
export type LotteryTypeKey = "6_49" | "3_20" | "power_38_8";

export const LOTTERY_CONFIG: Record<LotteryTypeKey, LotteryTypeConfig> = {
  "6_49": {
    range: 49,
    pickCount: 6,
    label: "大樂透",
    emoji: "🎰",
  },
  "3_20": {
    range: 20,
    pickCount: 3,
    label: "小樂透",
    emoji: "🎫",
  },
  power_38_8: {
    range: 38,
    pickCount: 6,
    label: "威力彩",
    emoji: "⚡",
    // 第二區：1~8 選 1，與第一區獨立（號碼可重疊，分屬不同區）
    special: { range: 8, pickCount: 1, label: "第二區" },
  },
};

// 傳內建的 key 時一定有設定，傳使用者 / DB 來的字串才可能是 null。
export function getLotteryConfig(lotteryType: LotteryTypeKey): LotteryTypeConfig;
export function getLotteryConfig(
  lotteryType: string | null | undefined,
): LotteryTypeConfig | null;
export function getLotteryConfig(
  lotteryType: string | null | undefined,
): LotteryTypeConfig | null {
  if (!lotteryType) return null;
  return LOTTERY_CONFIG[lotteryType as LotteryTypeKey] || null;
}

export function listLotteryTypes(): LotteryTypeKey[] {
  return Object.keys(LOTTERY_CONFIG) as LotteryTypeKey[];
}

/** 隨機抽 count 個不重複號碼（1..max），回傳排序後的陣列。 */
export function pickRandomNumbers(count: number, max: number): number[] {
  if (count > max) {
    throw new Error(`pickRandomNumbers: count(${count}) > max(${max})`);
  }
  const picked = new Set<number>();
  while (picked.size < count) {
    const n = crypto.randomInt(1, max + 1);
    picked.add(n);
  }
  return [...picked].sort((a, b) => a - b);
}

export type ValidateNumbersResult =
  | { ok: true; numbers: number[] }
  | { ok: false; error: string };

// 分隔符只有這一份：原本單組與包牌各抄一份，包牌那份把全形「，」誤寫成第二個半形逗號，
// 玩家用全形逗號貼包牌號碼時整串切不開，會被當成一個 token 而報「不是有效號碼」。
const TOKEN_SEPARATORS = /[\s,，、.。/\\\-+]+/;

function tokenize(rawInput: string): string[] {
  return rawInput
    .split(TOKEN_SEPARATORS)
    .map((t) => t.trim())
    .filter(Boolean);
}

// token → 號碼，同時檢查「是整數」「在範圍內」「不重複」。
function parseNumberTokens(
  tokens: string[],
  range: number
): ValidateNumbersResult {
  const numbers: number[] = [];
  for (const t of tokens) {
    const n = Number(t);
    if (!Number.isInteger(n)) {
      return { ok: false, error: `「${t}」不是有效號碼` };
    }
    if (n < 1 || n > range) {
      return { ok: false, error: `「${n}」超出範圍(1-${range})` };
    }
    numbers.push(n);
  }

  const unique = new Set(numbers);
  if (unique.size !== numbers.length) {
    return { ok: false, error: "號碼不能重複" };
  }

  return { ok: true, numbers: [...unique].sort((a, b) => a - b) };
}

/** 驗證玩家輸入的單組號碼。 */
export function validateNumbers(
  rawInput: unknown,
  lotteryType: string
): ValidateNumbersResult {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg) return { ok: false, error: "玩法不存在" };

  if (typeof rawInput !== "string") {
    return { ok: false, error: "號碼格式錯誤" };
  }

  const tokens = tokenize(rawInput);

  if (tokens.length !== cfg.pickCount) {
    return {
      ok: false,
      error: `${cfg.label}需要選 ${cfg.pickCount} 個號碼,你輸入了 ${tokens.length} 個`,
    };
  }

  return parseNumberTokens(tokens, cfg.range);
}

/** 驗證包牌輸入（比 pickCount 多、但不超過 maxBaseNumbers 個號碼）。 */
export function validateWheelingNumbers(
  rawInput: unknown,
  lotteryType: string,
  maxBaseNumbers: number
): ValidateNumbersResult {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg) return { ok: false, error: "玩法不存在" };

  if (typeof rawInput !== "string") {
    return { ok: false, error: "號碼格式錯誤" };
  }

  const tokens = tokenize(rawInput);

  if (tokens.length <= cfg.pickCount) {
    return {
      ok: false,
      error: `包牌需要選超過 ${cfg.pickCount} 個號碼(目前 ${tokens.length} 個)`,
    };
  }
  if (tokens.length > maxBaseNumbers) {
    return {
      ok: false,
      error: `包牌最多 ${maxBaseNumbers} 個號碼(目前 ${tokens.length} 個)`,
    };
  }

  return parseNumberTokens(tokens, cfg.range);
}

/** 比對中獎號碼數。 */
export function countMatches(
  ticketNumbers: number[],
  winningNumbers: number[]
): number {
  const winSet = new Set(winningNumbers);
  let matched = 0;
  for (const n of ticketNumbers) {
    if (winSet.has(n)) matched++;
  }
  return matched;
}

/** 包牌:把 base 號碼展開成所有 C(n, pickCount) 組合。 */
export function generateCombinations(
  baseNumbers: number[],
  pickCount: number
): number[][] {
  const sorted = [...baseNumbers].sort((a, b) => a - b);
  const result: number[][] = [];

  function pick(start: number, current: number[]): void {
    if (current.length === pickCount) {
      result.push([...current]);
      return;
    }
    for (let i = start; i < sorted.length; i++) {
      current.push(sorted[i]);
      pick(i + 1, current);
      current.pop();
    }
  }

  pick(0, []);
  return result;
}

/** 該玩法是否有第二區（威力彩式雙區）。 */
export function hasSecondZone(lotteryType: string): boolean {
  return !!getLotteryConfig(lotteryType)?.special;
}

/** 隨機抽第二區號碼（pickCount 為 1 時回傳單一數字）。 */
export function pickRandomSpecial(lotteryType: string): number | number[] | null {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg?.special) return null;
  const picked = pickRandomNumbers(cfg.special.pickCount, cfg.special.range);
  return cfg.special.pickCount === 1 ? picked[0] : picked;
}

export type ValidateSpecialResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

/** 驗證玩家輸入的第二區號碼（單一數字）。 */
export function validateSpecial(
  rawInput: unknown,
  lotteryType: string
): ValidateSpecialResult {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg?.special) return { ok: false, error: "此玩法沒有第二區" };
  const label = cfg.special.label || "第二區";
  const range = cfg.special.range;
  if (typeof rawInput !== "string" || !rawInput.trim()) {
    return { ok: false, error: `請輸入${label}號碼(1-${range})` };
  }
  const n = Number(rawInput.trim());
  if (!Number.isInteger(n) || n < 1 || n > range) {
    return { ok: false, error: `${label}必須是 1-${range} 的整數` };
  }
  return { ok: true, value: n };
}

/**
 * 一組號碼裡是否存在長度 ≥ minRun 的連號（連續整數）。
 * 例：[3,7,8,9,20] minRun=3 → true（7・8・9）。
 */
export function hasConsecutiveRun(numbers: number[], minRun: number): boolean {
  if (!Array.isArray(numbers) || numbers.length < minRun) return false;
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  let run = 1;
  for (let i = 1; i < sorted.length; i++) {
    run = sorted[i] === sorted[i - 1] + 1 ? run + 1 : 1;
    if (run >= minRun) return true;
  }
  return false;
}

/** 數學公式 C(n, k)。 */
export function combinationCount(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  k = Math.min(k, n - k);
  let result = 1;
  for (let i = 0; i < k; i++) {
    result = (result * (n - i)) / (i + 1);
  }
  return Math.round(result);
}
