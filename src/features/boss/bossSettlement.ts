// 擊殺後的收尾：結算 → 發獎 → 公告。玩家攻擊與管理指令共用同一條路徑，
// 兩邊各寫一份的話其中一份遲早會漏發獎或漏公告。
import type { Client, Guild } from "discord.js";
import * as bossEngine from "./bossEngine";
import * as bossRewards from "./bossRewards";
import * as bossAnnouncer from "./bossAnnouncer";

export async function settleAndAnnounce(client: Client, guild: Guild | null, bossId: string) {
  const bossDoc = await client.bossEventsCollection.findOne({ boss_id: bossId });
  if (!bossDoc || bossDoc.settled_at) return null;
  const settlement = await bossEngine.settleBoss(client, bossDoc);
  if (!settlement) return null;
  await bossRewards.distribute(client, guild, settlement);
  await bossAnnouncer.announceSettlement(client, settlement);
  return settlement;
}
