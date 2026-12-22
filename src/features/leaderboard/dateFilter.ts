import { DateTime } from "luxon";
import type { Filter } from "mongodb";

// 統計三表的 date 是 Asia/Taipei 的 ISO 日期字串，所以區間過濾全部靠字串比大小。
type DateFilter = { date?: string | { $gte: string } };

/**
 * 訊息 / 語音 / 頻道三個榜共用的時間區間條件（`all` 不加任何條件）。
 * 賭場榜不走這裡：它沒有 `all`，而且 period 認不得時預設落在 week。
 */
export function periodDateFilter(period: string): DateFilter {
  const now = DateTime.now().setZone("Asia/Taipei");
  switch (period) {
    case "today":
      return { date: now.toISODate() as string };
    case "week":
      return { date: { $gte: now.startOf("week").toISODate() as string } };
    case "month":
      return { date: { $gte: now.startOf("month").toISODate() as string } };
    case "all":
    default:
      return {};
  }
}

/** 給 aggregate 的 `$match` 用：驅動的 `Filter<T>` 吃不下「欄位可能是字串也可能是運算子物件」。 */
export function periodMatch<T>(period: string): Filter<T> {
  return periodDateFilter(period) as Filter<T>;
}
