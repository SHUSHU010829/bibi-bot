// 對所有玩家跑一次開鎮搬遷。手動腳本與自動開鎮共用。
import fs = require("node:fs");
import path = require("node:path");
import type { Client } from "discord.js";
import { applyFor, listPlayers, planFor, type MigrationPlan } from "./migration";

export const planDir = (): string => process.env.DATA_DIR || ".";

function writePlans(plans: MigrationPlan[], apply: boolean, log: (line: string) => void): void {
  // DATA_DIR 是掛在容器外的 volume，重新部署不會把備份弄丟
  const file = path.join(
    planDir(),
    `town-migration-${apply ? "backup" : "preview"}-${Date.now()}.json`,
  );
  fs.writeFileSync(file, JSON.stringify(plans, null, 2));
  log(`明細寫在 ${file}（含使用者 ID，不要放進 git）`);
}

export async function runMigration(
  client: Client,
  { apply, log, backup = true }: { apply: boolean; log: (line: string) => void; backup?: boolean },
): Promise<{ players: number; failed: number }> {
  const plans: MigrationPlan[] = [];
  for (const { userId, guildId } of await listPlayers(client)) {
    const plan = await planFor(client, userId, guildId);
    if (plan) plans.push(plan);
  }
  const sum = (pick: (p: MigrationPlan) => number) => plans.reduce((total, p) => total + pick(p), 0);
  log(`待搬遷玩家 ${plans.length} 人`);
  log(`道具折抵 ${sum((p) => p.refundCoins).toLocaleString()} 逼幣`);
  log(`補給 ${sum((p) => p.supplies)} 個（付費通行證 ${sum((p) => p.paidPasses)} 張、其他 ${sum((p) => p.passes - p.paidPasses)} 張）`);
  log(
    `代領舊任務 ${sum((p) => p.quests.length)} 件，共 ${sum((p) => [...p.quests, ...p.milestones].reduce((n, q) => n + q.coins, 0)).toLocaleString()} 逼幣（未含加成）`,
  );
  if (!plans.length) return { players: 0, failed: 0 };

  if (backup) writePlans(plans, apply, log);
  if (!apply) return { players: plans.length, failed: 0 };

  let failed = 0;
  for (const { userId, guildId } of plans) {
    try {
      await applyFor(client, userId, guildId);
    } catch (error) {
      failed += 1;
      log(`搬遷失敗 ${guildId}/${userId}：${error}`);
    }
  }
  log(`完成 ${plans.length - failed} 人，失敗 ${failed} 人`);
  return { players: plans.length, failed };
}
