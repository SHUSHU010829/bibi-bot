// 新手從第一次出勤那天起分天開放功能；以前就玩過的人全部直接開。
import type { Client } from "discord.js";
import { town } from "../../config";
import { hasPlayed } from "./playHistory";

export interface Unlocks {
  newbie: boolean;
  role: boolean;
  caravan: boolean;
  job: boolean;
  expedition: boolean;
}

export function unlocksFor(firstSortieAt: Date | undefined, now = Date.now()): Unlocks {
  const day = firstSortieAt ? Math.floor((now - firstSortieAt.getTime()) / 86400000) + 1 : 1;
  const newbie = day <= town.unlock.newbieDays;
  return {
    newbie,
    role: !newbie || day >= town.unlock.roleDay,
    caravan: !newbie || day >= town.unlock.caravanDay,
    job: !newbie || day >= town.unlock.jobDay,
    expedition: !newbie || day >= town.unlock.expeditionDay,
  };
}

const ALL_OPEN: Unlocks = { newbie: false, role: true, caravan: true, job: true, expedition: true };

export async function unlocks(client: Client, userId: string, guildId: string): Promise<Unlocks> {
  // 測試用：丟棄式資料庫裡每個人都是新手
  if (process.env.TOWN_SKIP_UNLOCK === "true") return ALL_OPEN;
  const profile = await client.townProfilesCollection.findOne({ userId, guildId }, { projection: { first_sortie_at: 1 } });
  // 聊天就會建立錢包，所以不能用錢包建立日判斷是不是新手
  if (!profile?.first_sortie_at && (await hasPlayed(client, userId, guildId))) return ALL_OPEN;
  return unlocksFor(profile?.first_sortie_at);
}

/** 出發成功後、入帳前呼叫：入帳會讓遊玩次數變成大於 0，之後就分不出新手 */
export async function markFirstSortie(client: Client, userId: string, guildId: string): Promise<void> {
  if (await hasPlayed(client, userId, guildId)) return;
  await client.townProfilesCollection.updateOne(
    { userId, guildId, first_sortie_at: { $exists: false } },
    { $set: { first_sortie_at: new Date() } },
  );
}
