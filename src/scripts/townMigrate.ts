// 開鎮搬遷的手動入口（開鎮時機器人會自己跑）。預設只試算；加 --apply 才寫入。用法見 docs/TOWN_TESTING.md。
import "dotenv/config";
import type { Client } from "discord.js";
import { MongoClient } from "mongodb";
import { declareCollections } from "../db/collections";
import { runMigration } from "../features/town/migrationRunner";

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

  await runMigration(client, { apply, log: console.log });
  await mongo.close();
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
