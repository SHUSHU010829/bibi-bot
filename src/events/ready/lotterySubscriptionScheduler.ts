// 樂透訂閱扣款排程:每個玩法在自己開獎前 30 分鐘各自觸發。

import "colors";
import { registerCron } from "../../utils/cronRegistry";

import { casino } from "../../config";
import { processAllSubscriptions } from "../../features/casino/lottery/subscriptions";
import { listLotteryTypes } from "../../features/casino/lottery/numbers";
import { buildSubscriptionCron } from "../../features/casino/lottery/schedule";
import type { Client } from "discord.js";

function lotterySubscriptionScheduler(client: Client) {
  const cfg = casino?.lottery;
  if (!cfg?.enabled) return;

  const tz = cfg.timezone || "Asia/Taipei";

  for (const t of listLotteryTypes()) {
    const typeCfg = cfg.types?.[t];
    if (!typeCfg?.enabled) continue;

    registerCron(client, {
      name: `lottery.subscription.${t}`,
      label: `樂透訂閱扣款 [${t}]`,
      schedule: buildSubscriptionCron(t),
      timezone: tz,
      runner: () => processAllSubscriptions(client, { lotteryType: t }),
    });
  }
}

export = lotterySubscriptionScheduler;
