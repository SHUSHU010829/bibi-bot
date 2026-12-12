require("colors");

const { registerCron } = require("../../utils/cronRegistry");
const config = require("../../config");
const { runFetchJob, runSendJob } = require("../../features/kobo99");

module.exports = async (client) => {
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
  const sendJob = () => runSendJob({ collection, cfg, webhookUrl, client, channelId, dryRun });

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
    label: "Kobo 每日 99 推播",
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
      console.log(`[ERROR] Kobo99 啟動測試失敗：${err.stack || err.message}`.red);
    }
  }
};
