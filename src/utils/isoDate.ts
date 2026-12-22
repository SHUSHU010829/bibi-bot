import type { DateTime } from "luxon";

// luxon 的 toISODate() 型別是 `string | null`，null 只會在 DateTime 本身無效時出現
// —— 在本專案唯一的來源是「setZone() 吃到無效時區字串」，而時區一律來自 config 的字面值。
// 金幣系統用這個 ISO date 當每日上限 / 日報 / 金流紀錄的鍵，寫進 null 會讓每日上限整個失效，
// 所以設定真的錯時在這裡 fail fast，而不是讓 null 一路流進 DB。
export function requireIsoDate(dt: DateTime): string {
  const iso = dt.toISODate();
  if (iso === null) {
    throw new Error(`[isoDate] 無效的 DateTime（通常是時區設定錯誤）：${dt.invalidReason || "unknown"}`);
  }
  return iso;
}
