import type { Client } from "discord.js";
import grantCoins = require("../economy/grantCoins");
import * as gameTitleService from "../gameTitles/gameTitleService";
import * as clock from "./clock";

/** 發活動獎勵。試玩模式什麼都不發 */
export async function grantReward(
  client: Client,
  { guildId, userId, coins, titleId, festivalId }: {
    guildId: string;
    userId: string;
    coins: number;
    titleId: string | null;
    festivalId: string;
  },
): Promise<void> {
  if (clock.isSimulated()) return;
  if (coins > 0) {
    await grantCoins(client, { userId, guildId, source: "quest_event", amount: coins, meta: { festival: festivalId } });
  }
  if (titleId) {
    await gameTitleService.grant(client, { userId, guildId, titleId, announce: false, source: festivalId });
  }
}
