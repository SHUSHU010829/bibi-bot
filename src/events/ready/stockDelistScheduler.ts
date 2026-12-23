import { registerCron } from "../../utils/cronRegistry";
import { stockSystem } from "../../config";
import { runDailyScan } from "../../features/stock/delistService";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

async function stockDelistScheduler(client: Client) {
  if (!stockSystem?.enabled) {
    logger.debug(`[STOCK-DELIST] 股市系統未啟用，跳過下市排程`);
    return;
  }
  const cfg = stockSystem?.delisting;
  if (!cfg?.enabled) {
    logger.debug(`[STOCK-DELIST] 下市機制未啟用，跳過排程`);
    return;
  }
  if (!client.stockMarketCollection) {
    logger.warn(`[STOCK-DELIST] DB 未連線，跳過下市排程`);
    return;
  }

  // 收盤後掃描：推進整理期 / 抽新觸發 / 冷卻期滿換新股補位
  registerCron(client, {
    name: "stock.delist",
    label: "股市下市掃描",
    schedule: cfg.scanCronSchedule || "5 21 * * *",
    timezone: stockSystem.timezone || "Asia/Taipei",
    runner: () => runDailyScan(client),
  });
}

export = Object.assign(stockDelistScheduler, {
  runDailyScan: runDailyScan,
});
