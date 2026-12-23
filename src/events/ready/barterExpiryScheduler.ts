import { registerCron } from "../../utils/cronRegistry";
import * as barterService from "../../features/barter/barterService";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 交易所（舊物物交換告示板）到期退款。交易所已整合進 /市集，此排程只負責把
// 存量的過期掛單退回託管物品（原先缺少 cron，過期掛單的託管物永遠不會自動退）。
// 待舊掛單清空後可移除本檔與整個 barter feature。

async function sweepOnce(client: Client) {
  if (!client.barterListingsCollection) return { expired: 0 };
  try {
    const res = await barterService.sweepExpired(client);
    if (res?.expired) {
      logger.debug(`[BARTER] 交易所到期退款 ${res.expired} 筆`);
    }
    return res || { expired: 0 };
  } catch (e) {
    logger.error(`barter sweepExpired: ${e}`);
    return { expired: 0 };
  }
}

async function barterExpiryScheduler(client: Client) {
  registerCron(client, {
    name: "barter.expiry",
    label: "交易所掛單到期退款",
    schedule: "*/5 * * * *",
    runner: () => sweepOnce(client),
  });
}

export = barterExpiryScheduler;
