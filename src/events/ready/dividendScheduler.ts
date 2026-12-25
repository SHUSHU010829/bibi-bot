import { registerCron } from "../../utils/cronRegistry";
import { stockSystem } from "../../config";
import { payoutAll, announce, sendDmNotifications } from "../../features/stock/dividendService";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");
import { isModuleEnabled } from "../../features/guildSettings/service";

async function listGuildIdsWithMarket(client: Client) {
  if (!client.stockMarketCollection) return [];
  const ids: string[] = await client.stockMarketCollection.distinct("guildId", { enabled: { $ne: false } });
  return ids.filter((guildId) => isModuleEnabled(guildId, "stock"));
}

async function runPayout(client: Client) {
  const guildIds = await listGuildIdsWithMarket(client);
  let totalPaid = 0;
  let totalRecipients = 0;
  for (const guildId of guildIds) {
    try {
      const summaries = await payoutAll(client, guildId);
      if (summaries.length === 0) {
        logger.debug(`[DIV] guild=${guildId} 本週無人受惠（沒有持股或殖利率全為 0）`);
        continue;
      }
      const total = summaries.reduce((a, b) => a + b.totalPaid, 0);
      const hits = summaries.reduce((a, b) => a + b.recipients, 0);
      totalPaid += total;
      totalRecipients += hits;
      logger.info(`[DIV] guild=${guildId} 本週配息完成：${total.toLocaleString()} credits, ${hits} 筆派息, ${summaries.length} 支股票`);
      await announce(client, guildId, summaries);
      await sendDmNotifications(client, summaries);
    } catch (e) {
      logger.error(`[DIV] guild=${guildId} 配息失敗：${errStack(e) || errMessage(e) || e}`);
      throw e;
    }
  }
  return { guilds: guildIds.length, totalPaid, totalRecipients };
}

async function dividendScheduler(client: Client) {
  if (!stockSystem?.enabled) {
    logger.debug(`[DIV] 股市系統未啟用，跳過配息排程`);
    return;
  }
  const cfg = stockSystem?.dividend;
  if (!cfg?.enabled) {
    logger.debug(`[DIV] 配息未啟用，跳過排程`);
    return;
  }
  if (!client.stockMarketCollection || !client.userPortfolioCollection) {
    logger.warn(`[DIV] DB 未連線，跳過配息排程`);
    return;
  }

  registerCron(client, {
    name: "stock.dividend",
    label: "股票每週配息",
    schedule: cfg.cronSchedule || "0 9 * * 1",
    timezone: cfg.timezone || stockSystem.timezone || "Asia/Taipei",
    runner: () => runPayout(client),
  });
}

export = Object.assign(dividendScheduler, {
  runPayout: runPayout,
});
