// 開鎮搬遷。預設只試算；加 --apply 才寫入。用法見 docs/TOWN_TESTING.md。
import "dotenv/config";
import fs = require("node:fs");
import path = require("node:path");
import type { Client } from "discord.js";
import { MongoClient } from "mongodb";
import { declareCollections } from "../db/collections";
import { applyFor, listPlayers, planFor, type MigrationPlan } from "../features/town/migration";

const DB_NAME = "MorningBot";

(async () => {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("沒有 MONGO_URI");
  const apply = process.argv.includes("--apply");

  const mongo = new MongoClient(uri);
  await mongo.connect();
  const client = {} as Client;
  declareCollections(client, mongo.db(DB_NAME));
  console.log(`資料庫：${mongo.options.hosts.join(",")} / ${DB_NAME}（${apply ? "寫入" : "只試算"}）`);

  const plans: MigrationPlan[] = [];
  for (const { userId, guildId } of await listPlayers(client)) {
    const plan = await planFor(client, userId, guildId);
    if (plan) plans.push(plan);
  }
  const sum = (pick: (p: MigrationPlan) => number) => plans.reduce((total, p) => total + pick(p), 0);
  console.log(`待搬遷玩家 ${plans.length} 人`);
  console.log(`道具折抵 ${sum((p) => p.refundCoins).toLocaleString()} 逼幣`);
  console.log(`補給 ${sum((p) => p.supplies)} 個（付費通行證 ${sum((p) => p.paidPasses)} 張、其他 ${sum((p) => p.passes - p.paidPasses)} 張）`);
  console.log(
    `代領舊任務 ${sum((p) => p.quests.length)} 件，共 ${sum((p) => [...p.quests, ...p.milestones].reduce((n, q) => n + q.coins, 0)).toLocaleString()} 逼幣（未含加成）`,
  );

  // DATA_DIR 是掛在容器外的 volume，重新部署不會把備份弄丟
  const name = `town-migration-${apply ? "backup" : "preview"}-${Date.now()}.json`;
  const file = path.join(process.env.DATA_DIR || ".", name);
  fs.writeFileSync(file, JSON.stringify(plans, null, 2));
  console.log(`明細寫在 ${file}（含使用者 ID，不要放進 git）`);

  if (apply) {
    let done = 0;
    for (const { userId, guildId } of plans) {
      await applyFor(client, userId, guildId);
      done += 1;
    }
    console.log(`完成 ${done} 人`);
  }
  await mongo.close();
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
