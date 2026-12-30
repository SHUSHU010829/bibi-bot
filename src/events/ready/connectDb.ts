import { MongoClient } from "mongodb";
import type { Client } from "discord.js";
import { declareCollections } from "../../db/collections";
import { ensureIndexes } from "../../db/indexes";
import * as guildSettings from "../../features/guildSettings/service";
import { loadSupportKeys } from "../../features/support/apiKey";
import logger = require("../../utils/logger");

async function connectDb(client: Client) {
  // Idempotent guard：ready 事件理論上只跑一次（handler 改用 once），
  // 但若未來新增其他觸發點仍可能被重入，這裡防止重複建立 MongoClient
  // 造成連線洩漏。
  if (client.database) return;

  // 沒有 MONGO_URI 就不可能掛上任何 collection，繼續跑只會讓每一支指令在摸到
  // undefined collection 時各自爆 TypeError。直接結束程序，讓部署端重啟並把
  // 設定問題暴露在 log 最上面（型別上 client.*Collection 一律視為必然存在，
  // 見 docs/TYPESCRIPT_MIGRATION_PLAN.md §6.1）。
  if (!process.env.MONGO_URI) {
    logger.error(`[FATAL] MONGO_URI environment variable is not set!`);
    logger.error(`[FATAL] Please set MONGO_URI in your .env (see .env.example)`);
    process.exit(1);
  }

  const mongoClient = new MongoClient(process.env.MONGO_URI);

  try {
    logger.info(`[DATA] Connecting to MongoDB...`);
    await mongoClient.connect();

    const dbName = "MorningBot";
    const database = mongoClient.db(dbName);

    const collections = declareCollections(client, database);
    await ensureIndexes(database, collections);
    await guildSettings.loadAll(client);
    await loadSupportKeys(client);
  } catch (error) {
    logger.error(
      `Failed to connect to MongoDB:\n${error}`);
    logger.warn(
      `Database features will be disabled. Please check your MONGO_URI and network connection`);
  }
}

export = connectDb;
