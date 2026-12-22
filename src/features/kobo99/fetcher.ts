import axios from "axios";
import { parseWeeklyPage } from "./parser";
import type { ParsedBook } from "./parser";
import type { Cycle } from "./store";
import { blogUrls, resolveDate } from "./week";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  "Upgrade-Insecure-Requests": "1",
};

// 這些狀態碼代表被網站擋下，不是書單還沒發布
const BLOCKED_STATUS = new Set([401, 403, 429]);

export type FetchedBook = ParsedBook & { date: string };

export type FetchResult =
  | { status: "ok"; url: string; books: FetchedBook[] }
  | { status: "blocked" | "not_ready"; tried: string[] };

/**
 * 抓某一期的書單。還沒發布（404 / 解析不到書）回 { status: "not_ready" }，
 * 被網站擋（401 / 403 / 429）回 { status: "blocked" }。兩者都不丟錯，
 * 讓排程繼續重試而不會被 cronRegistry 連續錯誤停掉。
 */
export const fetchCycleBooks = async ({
  cycle,
  template,
  timeoutMs = 15000,
}: {
  cycle: Cycle;
  template: string;
  timeoutMs?: number;
}): Promise<FetchResult> => {
  const tried: string[] = [];
  let blocked = false;
  for (const url of blogUrls(template, cycle)) {
    const res = await axios.get(url, {
      headers: HEADERS,
      timeout: timeoutMs,
      maxRedirects: 3,
      responseType: "text",
      validateStatus: (s) => s < 500,
    });
    tried.push(`${url} → ${res.status}`);
    if (BLOCKED_STATUS.has(res.status)) blocked = true;
    if (res.status !== 200) continue;

    const books = parseWeeklyPage(res.data)
      .map((b) => ({ ...b, date: resolveDate(cycle, b.month, b.day) }))
      .filter((b): b is FetchedBook => !!b.date);
    if (books.length === 0) {
      tried.push(`${url} → 解析不到書`);
      continue;
    }
    return { status: "ok", url, books };
  }
  return { status: blocked ? "blocked" : "not_ready", tried };
};
