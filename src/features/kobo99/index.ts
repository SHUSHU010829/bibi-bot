import "colors";
import { DateTime } from "luxon";

import { cycleOf } from "./week";
import { fetchCycleBooks } from "./fetcher";
import * as store from "./store";
import { buildPayload, postToWebhook, postToChannel } from "./webhook";
import { SOURCES } from "./sources";
import type { Kobo99WeekDoc } from "../../types/db";

const WEEKDAY_ZH = ["一", "二", "三", "四", "五", "六", "日"];

const nowIn = (cfg) => DateTime.now().setZone(cfg.timezone || "Asia/Taipei");

/**
 * 抓本期（週四～下週三）書單存進 Kobo99Weeks。已抓齊 7 天就跳過。
 */
export const runFetchJob = async ({
  collection,
  cfg,
  now = nowIn(cfg),
  force = false,
}) => {
  const cycle = cycleOf(now);
  const existing = await store.getWeek(collection, cycle.id);
  if (!force && store.isComplete(existing)) {
    return { cycle: cycle.id, status: "already_complete" };
  }

  const result = await fetchCycleBooks({
    cycle,
    template: cfg.blogUrlTemplate,
    timeoutMs: cfg.requestTimeoutMs,
  });
  if (result.status === "blocked") {
    console.warn(
      `[WARN] Kobo99 ${cycle.id} 被 Kobo 擋下，抓不到書單：${result.tried.join("；")}`
        .yellow,
    );
    return { cycle: cycle.id, status: result.status, tried: result.tried };
  }
  if (result.status !== "ok") {
    console.log(
      `[INFO] Kobo99 ${cycle.id} 書單還沒出來：${result.tried.join("；")}`.gray,
    );
    return { cycle: cycle.id, status: result.status, tried: result.tried };
  }

  await store.saveWeek(collection, {
    cycle,
    url: result.url,
    books: result.books,
    keepDays: cfg.keepDays || 120,
  });
  const days = new Set(result.books.map((b) => b.date)).size;
  const missing = result.books.filter(
    (b) => !b.cover || !b.twUrl || !b.description,
  );
  console.log(
    `[INFO] Kobo99 ${cycle.id} 已存 ${result.books.length} 本（${days} 天）${
      missing.length ? `，${missing.length} 本欄位不完整` : ""
    }`.cyan,
  );
  return { cycle: cycle.id, status: "saved", books: result.books.length, days };
};

/**
 * 推播今天的 99 書。source 決定是 Kobo 還是 Readmoo（預設 Kobo）。
 * Kobo 且來源是網站時，今天的書還沒存就先抓一次；已推過就跳過。
 */
export const runSendJob = async ({
  collection,
  cfg,
  source = SOURCES.kobo,
  messageTemplate,
  webhookUrl,
  client,
  channelId,
  now = nowIn(cfg),
  dryRun = false,
}) => {
  // toISODate() 只有在 DateTime 本身無效（cfg.timezone 填了不存在的時區）時才回 null
  const today = now.toISODate() as string;
  const cycle = cycleOf(now);

  let doc = await store.getWeek(collection, cycle.id);
  const hasToday = (d?: Kobo99WeekDoc | null) => (d?.books || []).some((b) => b.date === today);
  // 書單來源是網站時才補抓；來源是 Discord 頻道就只看已存的
  if (
    source.canFetchWeb &&
    (cfg.source || "web") === "web" &&
    !hasToday(doc) &&
    !store.isComplete(doc)
  ) {
    await runFetchJob({ collection, cfg, now, force: true });
    doc = await store.getWeek(collection, cycle.id);
  }

  const books = (doc?.books || []).filter((b) => b.date === today);
  if (books.length === 0) {
    console.log(
      `[INFO] ${source.label}99 ${today} 沒有今天的書，這次不發`.gray,
    );
    return { source: source.key, date: today, status: "no_book" };
  }
  if (doc?.sent?.[today])
    return { source: source.key, date: today, status: "already_sent" };

  const claimed = await store.claimSend(collection, cycle.id, today);
  if (!claimed)
    return { source: source.key, date: today, status: "already_sent" };

  const weekday = books[0].weekday || WEEKDAY_ZH[now.weekday - 1];
  const messageText = (messageTemplate || source.defaultTemplate)
    .replace("{date}", now.toFormat("MM/dd"))
    .replace("{weekday}", weekday);
  const payload = buildPayload({ books, messageText });

  if (dryRun) {
    console.log(
      `[DRY-RUN] ${source.label}99 ${today}：\n${JSON.stringify(payload, null, 2)}`
        .yellow,
    );
    await store.releaseSend(collection, cycle.id, today);
    return {
      source: source.key,
      date: today,
      status: "dry_run",
      books: books.length,
    };
  }

  try {
    // 有設推播頻道就用 bot 身分發，否則走 webhook
    if (channelId)
      await postToChannel(client, channelId, { books, messageText });
    else
      await postToWebhook(webhookUrl, payload, {
        timeoutMs: cfg.requestTimeoutMs,
      });
  } catch (err) {
    await store.releaseSend(collection, cycle.id, today);
    throw err;
  }
  await store.confirmSend(collection, cycle.id, today);
  console.log(
    `[INFO] ${source.label}99 ${today} 已推播 ${books.length} 本`.cyan,
  );
  return {
    source: source.key,
    date: today,
    status: "sent",
    books: books.length,
  };
};
