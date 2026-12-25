// 新手分天開放身分與商隊。老玩家（錢包建立超過 newbieDays 天）全部直接開。
import type { Client } from "discord.js";
import { town } from "../../config";

export interface Unlocks {
  newbie: boolean;
  role: boolean;
  caravan: boolean;
  job: boolean;
  expedition: boolean;
}

export function unlocksFor(joinedAt: Date | undefined, now = Date.now()): Unlocks {
  const day = joinedAt ? Math.floor((now - joinedAt.getTime()) / 86400000) + 1 : 1;
  const newbie = day <= town.unlock.newbieDays;
  return {
    newbie,
    role: !newbie || day >= town.unlock.roleDay,
    caravan: !newbie || day >= town.unlock.caravanDay,
    job: !newbie || day >= town.unlock.jobDay,
    expedition: !newbie || day >= town.unlock.expeditionDay,
  };
}

export async function unlocks(client: Client, userId: string, guildId: string): Promise<Unlocks> {
  // 測試用：丟棄式資料庫裡每個人都是新手
  if (process.env.TOWN_SKIP_UNLOCK === "true") return { newbie: false, role: true, caravan: true, job: true, expedition: true };
  const wallet = await client.userCoinsCollection.findOne({ userId, guildId });
  return unlocksFor(wallet?.createdAt);
}
