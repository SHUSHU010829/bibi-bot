// 開獎號碼產生器(純函數)。

import crypto from "crypto";
import { pickRandomNumbers, getLotteryConfig } from "./numbers";

/** 為指定玩法抽出開獎號碼。 */
export function generateWinningNumbers(lotteryType: string): number[] {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg) throw new Error(`unknown lotteryType: ${lotteryType}`);
  return pickRandomNumbers(cfg.pickCount, cfg.range);
}

/**
 * 抽第二區號碼（威力彩式雙區，與第一區獨立）。
 * pickCount 為 1 時回傳單一數字，大於 1 時回傳陣列（原本 JSDoc 只寫了 number|null，漏了陣列那支）。
 */
export function generateSpecialNumber(
  lotteryType: string
): number | number[] | null {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg?.special) return null;
  const picked = pickRandomNumbers(cfg.special.pickCount, cfg.special.range);
  return cfg.special.pickCount === 1 ? picked[0] : picked;
}

/** 抽一顆「加碼球」：範圍同主號，但排除已開出的主號（保證是新號碼）。 */
export function generateBonusBall(
  lotteryType: string,
  excludeNumbers: number[] = []
): number | null {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg) throw new Error(`unknown lotteryType: ${lotteryType}`);
  const exclude = new Set(excludeNumbers);
  if (exclude.size >= cfg.range) return null;
  let n: number;
  do {
    n = crypto.randomInt(1, cfg.range + 1);
  } while (exclude.has(n));
  return n;
}

/** 產生 drawId 字串（dateStr 是 Asia/Taipei 的 YYYYMMDD，一期一天一個 key）。 */
export function buildDrawId(dateStr: string, lotteryType: string): string {
  return `${dateStr}-${lotteryType}`;
}
