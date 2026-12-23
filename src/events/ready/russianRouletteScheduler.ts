import { registerCron } from "../../utils/cronRegistry";
import { casino } from "../../config";
import { startGame } from "../../features/casino/russianRoulette/service";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 俄羅斯輪盤到期掃描：waiting 且 expiresAt 已過 → 自動開轉（不足 2 人由 startGame 自動退款）。
// setTimeout 在開桌當下也會排一次，這裡兜底 bot 重啟 / 漏觸發。startGame 有 atomic guard。

async function sweepOnce(client: Client) {
  if (!client.russianRouletteGamesCollection) return { started: 0 };
  const now = new Date();
  const cursor = client.russianRouletteGamesCollection.find({
    status: "waiting",
    expiresAt: { $lt: now },
  });

  let started = 0;
  while (await cursor.hasNext()) {
    const g = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!g) break;
    await startGame(client, g.gameId)
      .then((r) => {
        if (r.ok) started += 1;
      })
      .catch((e) =>
        logger.warn(`[ROULETTE] sweep start ${g.gameId} fail: ${e}`)
      );
  }
  return { started };
}

async function russianRouletteScheduler(client: Client) {
  const cfg = casino?.russianRoulette || {};
  if (cfg.enabled === false) return;

  registerCron(client, {
    name: "casino.russianRoulette.sweep",
    label: "俄羅斯輪盤到期開轉掃描",
    schedule: "* * * * *",
    runner: () => sweepOnce(client),
  });
}

export = russianRouletteScheduler;
