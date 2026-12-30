import { registerCron } from "../../utils/cronRegistry";
import * as theftService from "../../features/theft/theftService";
import * as theftBoard from "../../features/theft/theftBoard";
import { broadcast, wantedAnnounceContainer } from "../../features/theft/theftView";
import type { Client } from "discord.js";
import { guildIdsWithModule } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

async function refreshBoards(client: Client) {
  for (const guildId of guildIdsWithModule(client, "theft")) {
    await theftBoard.refresh(client, guildId);
  }
}

// 每分鐘掃到期的通緝：退回託管賞金、惡名 −1、標記 expired（潛伏成功）。
async function sweepOnce(client: Client) {
  if (!client.wantedListCollection) return { expired: 0 };

  // 先處理逾時未逃成的逃亡：送上通緝榜並公開通緝令
  const listed = await theftService.sweepFleeingTimeouts(client).catch(() => []);
  for (const l of listed) {
    logger.debug(`[THEFT] 逃亡逾時，送上通緝榜：user=${l.userId}`);
    await broadcast(client, l.guildId, wantedAnnounceContainer(l.userId, l.bounty, l.expiresAt)).catch(() => {});
  }

  const now = new Date();
  const cursor = client.wantedListCollection.find({
    status: "wanted",
    expires_at: { $lte: now },
  });

  let expired = 0;
  while (await cursor.hasNext()) {
    const wanted = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!wanted) break;
    try {
      const didExpire = await theftService.expireWanted(client, wanted);
      if (didExpire) {
        expired += 1;
        logger.debug(`[THEFT] 通緝時效到期洗白：user=${wanted.userId}`);
      }
    } catch (e) {
      logger.error(`theft expiry handle ${wanted.userId}: ${e}`);
    }
  }
  // 每分鐘重繪置頂看板：處理「時效到期 / 躲藏冷卻結束」這類沒有玩家事件的狀態變化
  await refreshBoards(client);
  return { expired };
}

async function theftExpiryScheduler(client: Client) {
  registerCron(client, {
    name: "theft.expiry",
    label: "通緝時效洗白",
    schedule: "* * * * *",
    runner: () => sweepOnce(client),
  });
  // 啟動時先建立 / 更新一次看板
  refreshBoards(client).catch(() => {});
}

export = theftExpiryScheduler;
