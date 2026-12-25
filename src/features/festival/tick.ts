import type { Client } from "discord.js";
import { withUserLock } from "../../utils/userLock";
import * as clock from "./clock";
import * as lanternRunner from "./lanternRunner";
import * as nianRunner from "./nianRunner";

const lockKey = (guildId: string) => `festival:tick:${guildId}`;

async function runTicks(client: Client, guildId: string): Promise<void> {
  const results = await Promise.allSettled([nianRunner.tick(client, guildId), lanternRunner.tick(client, guildId)]);
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

/** 排程和管理指令都走這裡；排隊執行，兩邊同時觸發也不會重複跑 */
export function tickAll(client: Client, guildId: string): Promise<void> {
  return withUserLock(lockKey(guildId), () => runTicks(client, guildId));
}

/** 撥時鐘也排進同一個隊伍，不會在結算途中切換；null 是回到真實時間 */
export function setClock(client: Client, guildId: string, targetMs: number | null): Promise<void> {
  return withUserLock(lockKey(guildId), async () => {
    if (targetMs === null) {
      clock.resetClock();
      return;
    }
    clock.simulateAt(targetMs);
    await runTicks(client, guildId);
  });
}
