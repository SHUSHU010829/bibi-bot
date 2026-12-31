// 時間到自動開鎮：規則由 isTownLive() 即時切換，這裡負責同時發放補償。
import fs = require("node:fs");
import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { developersId, serverId, town } from "../../config";
import * as serverFlags from "../serverFlags";
import { badOpenAtSetting, isTownLive, townOpenAt } from "./access";
import { planDir, runMigration } from "./migrationRunner";
import logger = require("../../utils/logger");

/** 開鎮瞬間還在跑的舊指令可能晚一步給出舊道具，隔一段時間再收尾一次 */
const SWEEP_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const MAX_RETRY_MS = 30 * 60 * 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
/** 連續失敗時每幾次再通知一次 */
const NOTIFY_EVERY = 10;

/** 記號跟著開鎮時間走：關掉後改時間重開，會再折抵關閉期間拿到的舊道具 */
const migratedFlag = () => `town_migrated_${townOpenAt() ?? "manual"}`;

async function tellDevelopers(client: Client, content: string): Promise<void> {
  for (const id of developersId) {
    try {
      const user = await client.users.fetch(id);
      await user.send({ content });
    } catch (error) {
      logger.warn(`[TOWN] 私訊開發者 ${id} 失敗：${error}`);
    }
  }
}

async function open(client: Client): Promise<void> {
  const flag = migratedFlag();
  if (await serverFlags.isSet(client, serverId, flag)) return;
  logger.info("[TOWN] 逼逼鎮開張，開始發放補償");

  let failures = 0;
  let backedUp = false;
  const run = async (final: boolean): Promise<void> => {
    const lines: string[] = [];
    let problem = "";
    try {
      const { failed } = await runMigration(client, {
        apply: true,
        // 重試時不重寫備份，免得一直失敗堆出一堆檔案
        backup: final ? failures === 0 : !backedUp,
        log: (line) => {
          if (line.startsWith("明細寫在")) backedUp = true;
          lines.push(line);
          logger.info(`[TOWN] ${line}`);
        },
      });
      if (failed) problem = `${failed} 人沒有發完`;
    } catch (error) {
      problem = String(error);
      logger.error(`[TOWN] 開鎮補償失敗：${error}`);
    }

    if (problem) {
      failures += 1;
      if (failures % NOTIFY_EVERY === 1) {
        await tellDevelopers(client, `⚠️ 逼逼鎮開鎮補償第 ${failures} 次失敗：${problem.slice(0, 500)}\n會自動重試，已發的不會重複發。`);
      }
      again(Math.min(RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS), final);
      return;
    }
    failures = 0;
    if (final) {
      await serverFlags.set(client, serverId, flag);
      logger.info("[TOWN] 開鎮補償收尾完成");
      return;
    }
    await tellDevelopers(client, `🏘️ 逼逼鎮開張，補償已發放。\n${lines.filter((l) => !l.startsWith("明細")).join("\n")}`);
    again(SWEEP_MS, true);
  };
  const again = (delay: number, final: boolean) => {
    setTimeout(() => {
      run(final).catch((error) => {
        logger.error(`[TOWN] 開鎮補償排程失敗：${error}`);
        again(RETRY_MS, final);
      });
    }, delay);
  };
  await run(false);
}

/** 排到開鎮時間。開鎮時間已過但補償還沒發完（例如中途重啟）會接著發。 */
async function schedule(client: Client): Promise<void> {
  if (isTownLive()) return open(client);
  const at = townOpenAt();
  if (at === null) return;
  const wait = Math.min(Math.max(at - Date.now(), 0), MAX_TIMEOUT_MS);
  setTimeout(() => {
    schedule(client).catch((error) => logger.error(`[TOWN] 開鎮排程失敗：${error}`));
  }, wait);
}

/** 開機時呼叫一次。先把會讓開鎮出錯的設定講出來，再排時間。 */
export async function scheduleOpening(client: Client): Promise<void> {
  const bad = badOpenAtSetting();
  if (bad) {
    logger.error(`[TOWN] TOWN_OPEN_AT「${bad}」格式不對，不會自動開鎮`);
    await tellDevelopers(client, `⚠️ 開鎮時間「${bad}」格式不對，逼逼鎮不會自動開。請改成像 2027-01-15T12:00:00+08:00 的寫法，或填 never。`);
  }
  if (!developersId.length) logger.warn("[TOWN] 沒有設定 DEVELOPER_IDS，開鎮補償的結果只會寫在 log");
  const at = townOpenAt();
  if (at !== null && !isTownLive()) {
    const local = DateTime.fromMillis(at, { zone: town.timezone }).toFormat("yyyy/MM/dd HH:mm");
    logger.info(`[TOWN] 自動開鎮時間：${local}（台灣時間）`);
    try {
      fs.accessSync(planDir(), fs.constants.W_OK);
    } catch (error) {
      logger.error(`[TOWN] 備份資料夾不能寫入：${error}`);
      await tellDevelopers(client, `⚠️ 備份資料夾 ${planDir()} 不能寫入，開鎮時補償會發不出去。請在 ${local} 前修好。`);
    }
  }
  await schedule(client);
}
