import "colors";

import { registerCron } from "../../utils/cronRegistry";
import config = require("../../config");
import { runFetchJob, runSendJob } from "../../features/kobo99";
import { SOURCES } from "../../features/kobo99/sources";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { Client } from "discord.js";

async function kobo99Scheduler(client: Client) {
  const cfg = config.kobo99;
  if (!cfg || !cfg.enabled || process.env.KOBO99_ENABLED === "false") {
    console.log(`[INFO] Kobo 每日 99 推播未啟用`.gray);
    return;
  }

  const webhookUrl = process.env.KOBO99_WEBHOOK_URL;
  const channelId = process.env.KOBO99_CHANNEL_ID;
  const dryRun = process.env.KOBO99_DRY_RUN === "true";
  if (!channelId && !webhookUrl && !dryRun) {
    console.log(`[ERROR] Kobo 每日 99 推播：KOBO99_CHANNEL_ID 和 KOBO99_WEBHOOK_URL 都未設定`.red);
    return;
  }

  const collection = client.kobo99WeeksCollection;
  if (!collection) {
    console.log(`[ERROR] Kobo 每日 99 推播：Kobo99Weeks collection 未就緒`.red);
    return;
  }

  const timezone = cfg.timezone || "Asia/Taipei";
  const fetchJob = () => runFetchJob({ collection, cfg });

  // 推播目標：Kobo 一定有；Readmoo 預設跟 Kobo 發在同一個頻道（或同一個 webhook），
  // 在 Kobo 那則之後送出。READMOO99_CHANNEL_ID / READMOO99_WEBHOOK_URL 可改發到別處。
  const targets = [
    {
      source: SOURCES.kobo,
      collection,
      messageTemplate: cfg.messageTemplate,
      channelId,
      webhookUrl,
    },
  ];
  const readmooCfg = cfg.readmoo || {};
  if (readmooCfg.enabled !== false && process.env.READMOO99_ENABLED !== "false") {
    if (client.readmoo99WeeksCollection) {
      targets.push({
        source: SOURCES.readmoo,
        collection: client.readmoo99WeeksCollection,
        messageTemplate: readmooCfg.messageTemplate,
        channelId: process.env.READMOO99_CHANNEL_ID || channelId,
        webhookUrl: process.env.READMOO99_WEBHOOK_URL || webhookUrl,
      });
    } else {
      console.log(`[ERROR] Readmoo 每日 99 推播：Readmoo99Weeks collection 未就緒`.red);
    }
  } else {
    console.log(`[INFO] Readmoo 每日 99 推播未啟用`.gray);
  }

  // 依序發，一家失敗不影響另一家；有失敗就丟出去讓 cron 記錄，下一輪（30 分鐘後）重試
  const sendJob = async () => {
    const results: Awaited<ReturnType<typeof runSendJob>>[] = [];
    const errors: string[] = [];
    for (const t of targets) {
      try {
        results.push(await runSendJob({ ...t, cfg, client, dryRun }));
      } catch (err) {
        console.log(`[ERROR] ${t.source.label}99 推播失敗：${errStack(err) || errMessage(err)}`.red);
        errors.push(`${t.source.label}: ${errMessage(err)}`);
      }
    }
    if (errors.length) throw new Error(`每日 99 推播失敗：${errors.join("；")}`);
    return results;
  };

  // 來源是 "web" 才直接抓 Kobo 網站；Kobo 用 Cloudflare 擋伺服器請求，預設改由
  // Discord 頻道收書單（見 events/messageCreate/kobo99Inbox.js）
  const source = cfg.source || "web";
  if (source === "web") {
    // 抓不到（還沒發文）不算失敗，但網路錯誤會丟例外；不要因為連續失敗就把排程停掉
    registerCron(client, {
      name: "kobo99.fetch",
      label: "Kobo 一週99書單抓取",
      schedule: cfg.fetchCron || "5 6-23 * * 4",
      timezone,
      runner: fetchJob,
      maxConsecutiveErrors: Infinity,
    });
  } else if (!process.env.KOBO99_INBOX_CHANNEL_ID) {
    console.log(`[WARN] Kobo 每日 99：書單來源是 Discord，但 KOBO99_INBOX_CHANNEL_ID 未設定`.yellow);
  }
  registerCron(client, {
    name: "kobo99.send",
    label: "每日 99 推播（Kobo / Readmoo）",
    schedule: cfg.sendCron || "0,30 10-22 * * *",
    timezone,
    runner: sendJob,
    maxConsecutiveErrors: Infinity,
  });

  if (process.env.KOBO99_RUN_ON_START === "true") {
    try {
      if (source === "web") await fetchJob();
      await sendJob();
    } catch (err) {
      console.log(`[ERROR] Kobo99 啟動測試失敗：${errStack(err) || errMessage(err)}`.red);
    }
  }
}

export = kobo99Scheduler;
