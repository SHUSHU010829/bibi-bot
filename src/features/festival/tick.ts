import type { Client } from "discord.js";
import { withUserLock } from "../../utils/userLock";
import * as lanternRunner from "./lanternRunner";
import * as nianRunner from "./nianRunner";

/** 排程和管理指令都走這裡；排隊執行，兩邊同時觸發也不會重複跑 */
export function tickAll(client: Client, guildId: string): Promise<void> {
  return withUserLock(`festival:tick:${guildId}`, async () => {
    const results = await Promise.allSettled([nianRunner.tick(client, guildId), lanternRunner.tick(client, guildId)]);
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  });
}
