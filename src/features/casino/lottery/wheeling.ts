// 包牌:把 N 個 base 號碼展開成所有 C(N, k) 組票券。

import {
  generateCombinations,
  combinationCount,
  getLotteryConfig,
} from "./numbers";

/** 計算包牌總票價與組合數。 */
export function calculateWheelingCost(
  baseNumberCount: number,
  lotteryType: string,
  ticketPrice: number
): { combinations: number; totalCost: number } {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg) throw new Error(`unknown lotteryType: ${lotteryType}`);
  const combinations = combinationCount(baseNumberCount, cfg.pickCount);
  return {
    combinations,
    totalCost: combinations * ticketPrice,
  };
}

/** 展開包牌號碼,回傳所有組合。 */
export function expandWheel(
  baseNumbers: number[],
  lotteryType: string
): number[][] {
  const cfg = getLotteryConfig(lotteryType);
  if (!cfg) throw new Error(`unknown lotteryType: ${lotteryType}`);
  return generateCombinations(baseNumbers, cfg.pickCount);
}
