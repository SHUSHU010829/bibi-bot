// 時間到自動開鎮：規則由 isTownLive() 即時切換，這裡負責同時發放補償。
import type { Client } from "discord.js";
import { serverId } from "../../config";
import * as serverFlags from "../serverFlags";
import { isTownLive, townOpenAt } from "./access";
import { runMigration } from "./migrationRunner";
import logger = require("../../utils/logger");

export const MIGRATED_FLAG = "town_migrated";
/** 開鎮瞬間還在跑的舊指令可能晚一步給出舊道具，隔一段時間再收尾一次 */
export const SWEEP_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

async function migrateOnce(client: Client): Promise<boolean> {
  try {
    const { failed } = await runMigration(client, { apply: true, log: (line) => logger.info(`[TOWN] ${line}`) });
    return failed === 0;
  } catch (error) {
    logger.error(`[TOWN] 開鎮搬遷失敗：${error}`);
    return false;
  }
}

async function open(client: Client): Promise<void> {
  if (await serverFlags.isSet(client, serverId, MIGRATED_FLAG)) return;
  logger.info("[TOWN] 逼逼鎮開張，開始發放補償");
  const again = (delay: number, final: boolean) =>
    setTimeout(async () => {
      if ((await migrateOnce(client)) && final) await serverFlags.set(client, serverId, MIGRATED_FLAG);
      else again(final ? RETRY_MS : SWEEP_MS, true);
    }, delay);
  if (await migrateOnce(client)) again(SWEEP_MS, true);
  else again(RETRY_MS, false);
}

/** 開機時呼叫一次。開鎮時間已過但補償還沒發完（例如中途重啟）會接著發。 */
export async function scheduleOpening(client: Client): Promise<void> {
  if (isTownLive()) return open(client);
  const at = townOpenAt();
  if (at === null) return;
  const wait = Math.min(Math.max(at - Date.now(), 0), MAX_TIMEOUT_MS);
  setTimeout(() => {
    scheduleOpening(client).catch((error) => logger.error(`[TOWN] 開鎮排程失敗：${error}`));
  }, wait);
}
