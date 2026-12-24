// 逼逼鎮試玩啟動器：讀 .env.test，確認不會碰到正式環境後才啟動 bot。用法見 docs/TOWN_TESTING.md。
import fs = require("node:fs");
import path = require("node:path");
import dotenv = require("dotenv");
import { MongoClient } from "mongodb";
import { envProblem } from "../features/town/testGuard";

const MARKER = "TownTestMarker";

/** 一律蓋掉：會對外發送、或讓測試機器人冒充正式服務的設定 */
const BLANKED = {
  TEST_BOT: "true",
  KOBO99_ENABLED: "false",
  READMOO99_ENABLED: "false",
  FREE_GAMES_ENABLED: "false",
  TWITCH_LIVE_ENABLED: "false",
  KOBO99_WEBHOOK_URL: "",
  READMOO99_WEBHOOK_URL: "",
  HEALTHCHECK_URL: "",
  DONATION_GRANT_SECRET: "",
  DASHBOARD_READONLY_SECRET: "",
  ANTHROPIC_API_KEY: "",
};

function stop(reason: string): never {
  console.error(`[town:test] 沒有啟動：${reason}`);
  process.exit(1);
}

async function assertTestDatabase(uri: string) {
  const mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await mongo.connect();
  try {
    const db = mongo.db("MorningBot");
    if (await db.collection(MARKER).findOne({})) return;
    for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
      if (await db.collection(name).findOne({})) {
        stop("這個資料庫裡已經有資料、又不是本啟動器建立的。請換一個空的測試資料庫。");
      }
    }
    await db.collection(MARKER).insertOne({ created_at: new Date() });
  } finally {
    await mongo.close();
  }
}

(async () => {
  if (fs.existsSync(path.resolve(".env"))) {
    stop("這個資料夾有 .env（正式設定）。請在另一份乾淨的程式碼裡測試。");
  }
  const loaded = dotenv.config({ path: ".env.test" });
  if (loaded.error) stop("找不到 .env.test");
  const problem = envProblem(process.env);
  if (problem) stop(problem);
  await assertTestDatabase(process.env.MONGO_URI as string);

  process.env.TOWN_OPEN_TO_ALL ??= "true";
  process.env.TOWN_SKIP_UNLOCK ??= "true";
  process.env.DATA_DIR = path.resolve(".test-data");
  Object.assign(process.env, BLANKED);
  console.log("[town:test] 使用本機測試資料庫，啟動中…");
  require("../index");
})().catch((error) => stop(error.message));
