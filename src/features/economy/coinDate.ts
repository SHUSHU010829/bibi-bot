import { DateTime } from "luxon";
import { coinSystem } from "../../config";

/**
 * 金流的「今天」：CoinTransactions.date 與所有每日上限都以此為準。
 *
 * 時區寫錯會讓 DateTime 變成 invalid、toISODate() 回 null，而 date 是每日額度聚合的
 * 唯一依據——寧可啟動後第一筆金流就炸開，也不要安靜地寫一串 null 進 DB。
 */
export function todayIso(): string {
  const tz = coinSystem.daily.resetTimezone;
  const iso = DateTime.now().setZone(tz).toISODate();
  if (!iso) throw new Error(`coinSystem.daily.resetTimezone 不是有效時區：${tz}`);
  return iso;
}
