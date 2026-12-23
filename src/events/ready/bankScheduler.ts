import { coinSystem, bank } from "../../config";
import * as loanService from "../../features/bank/loanService";
import { registerCron } from "../../utils/cronRegistry";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

async function bankScheduler(client: Client) {
  if (!coinSystem?.enabled || !bank?.loan?.enabled) return;

  registerCron(client, {
    name: "bank.loanOverdue",
    label: "貸款逾期結算",
    schedule: "0 3 * * *",
    timezone: coinSystem?.daily?.resetTimezone || "Asia/Taipei",
    runner: async () => {
      const res = await loanService.processOverdue(client);
      if (res.penalized || res.defaulted) {
        logger.warn(
          `[BANK] 逾期貸款結算：加罰 ${res.penalized} 筆、違約 ${res.defaulted} 筆`);
      }
      return res;
    },
  });
}

export = bankScheduler;
