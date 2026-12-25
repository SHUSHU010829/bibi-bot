import { casino } from "../../config";
import parseBetAmount = require("../../utils/parseBetAmount");

const DEFAULT_MAX_BET = 1_000_000;

export function maxBet(): number {
  return casino?.maxBet ?? DEFAULT_MAX_BET;
}

/** 超過單注上限時回傳給玩家看的說明，沒超過回 null。多注的遊戲請傳整局合計。 */
export function overLimitReason(amount: number): string | null {
  const max = maxBet();
  if (amount <= max) return null;
  return `一局最多下注 ${max.toLocaleString()} credits，你下了 ${amount.toLocaleString()}`;
}

/** 解析賭場下注：梭哈與百分比超過上限時自動降到上限，直接輸入的金額超過就拒絕。 */
export function parseCasinoBet(raw: unknown, balance: number): ReturnType<typeof parseBetAmount> {
  const parsed = parseBetAmount(raw, balance);
  if (parsed.ok !== true) return parsed;
  if (parsed.mode === "all" || parsed.mode === "percent") {
    return { ...parsed, amount: Math.min(parsed.amount, maxBet()) };
  }
  const reason = overLimitReason(parsed.amount);
  return reason ? { ok: false, reason } : parsed;
}
