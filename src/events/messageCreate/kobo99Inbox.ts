import config = require("../../config");
import * as store from "../../features/kobo99/store";
import { parseInboxMessage } from "../../features/kobo99/inbox";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { Client, Message } from "discord.js";
import type { Kobo99Book } from "../../types/db";
import logger = require("../../utils/logger");

// ============================================================
// 每日 99 書單收件頻道（Kobo / Readmoo）
// Muse 把整理好的書單（JSON）貼到 KOBO99_INBOX_CHANNEL_ID 指定的頻道，
// 這裡依 source 欄位（不分大小寫，沒帶就當 Kobo）驗證後存進 Kobo99Weeks 或
// Readmoo99Weeks，每天 10 點的推播排程照常從資料庫取書。
// ============================================================

const allowedAuthors = () =>
  (process.env.KOBO99_INBOX_AUTHOR_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

async function kobo99Inbox(client: Client, message: Message) {
  const channelId = process.env.KOBO99_INBOX_CHANNEL_ID;
  if (!channelId || message.channelId !== channelId) return;
  if (message.author?.id === client.user?.id) return;

  const cfg = config.kobo99;
  if (!cfg || !cfg.enabled || process.env.KOBO99_ENABLED === "false") return;

  const authors = allowedAuthors();
  const fromWebhook = !!message.webhookId && authors.includes(message.webhookId);
  if (authors.length && !authors.includes(message.author?.id) && !fromWebhook) {
    return;
  }

  try {
    const { found, rawCount, unknownSource, groups } = await parseInboxMessage(message, {
      timezone: cfg.timezone || "Asia/Taipei",
      timeoutMs: cfg.requestTimeoutMs,
    });
    if (found === 0) return; // 不是書單訊息，安靜略過

    const saved: string[] = [];
    let missingStore = 0;
    for (const { source, cycle, books } of groups) {
      // collectionProp 是 client 上那個 collection 的欄位名（kobo99 / readmoo 兩種）
      const collection = client[
        source.collectionProp as "kobo99WeeksCollection" | "readmoo99WeeksCollection"
      ];
      if (!collection) {
        missingStore += books.length;
        saved.push(`${source.label} ${cycle.id}：資料庫還沒就緒，這 ${books.length} 本沒存`);
        continue;
      }
      const { total, days } = await store.mergeBooks(collection, {
        cycle,
        books,
        keepDays: cfg.keepDays || 120,
      });
      const noLink = books.filter((b: Kobo99Book) => !b.url || !b.cover).length;
      saved.push(
        `${source.label} ${cycle.id}：收到 ${books.length} 本，這期共 ${total} 本 / ${days} 天` +
          (noLink ? `（${noLink} 本缺連結或封面）` : "")
      );
    }

    const accepted = groups.reduce((n, g) => n + g.books.length, 0) - missingStore;
    const dropped = rawCount - unknownSource - accepted - missingStore;
    const notes: string[] = [];
    if (dropped) notes.push(`略過 ${dropped} 本（日期或書名不對）`);
    if (unknownSource) notes.push(`略過 ${unknownSource} 本（source 不是 Kobo 或 Readmoo）`);

    if (accepted <= 0) {
      await message.react("⚠️").catch(() => {});
      const why = "沒有可用的書：每本都要有 date（YYYY-MM-DD）和 title，source 要是 Kobo 或 Readmoo。";
      await message.reply([why, ...saved, ...notes].join("\n")).catch(() => {});
      return;
    }

    await message.react("✅").catch(() => {});
    await message.reply([...saved, ...notes].join("\n")).catch(() => {});
    logger.info(`Kobo99 收件頻道：${saved.join("；")}`);
  } catch (err) {
    logger.error(`Kobo99 收件頻道處理失敗：${errStack(err) || errMessage(err)}`);
    await message.react("❌").catch(() => {});
  }
}

export = kobo99Inbox;
