import { test } from "node:test";
import assert from "node:assert/strict";
import { envProblem, isLocalMongoUri } from "./testGuard";

test("只接受本機資料庫", () => {
  assert.ok(isLocalMongoUri("mongodb://127.0.0.1:27018/"));
  assert.ok(isLocalMongoUri("mongodb://user:pass@localhost:27017/MorningBot?authSource=admin"));
  assert.ok(!isLocalMongoUri("mongodb://user:pass@mongo:27017/MorningBot"));
  assert.ok(!isLocalMongoUri("mongodb+srv://user:pass@cluster.example.net/"));
  assert.ok(!isLocalMongoUri("mongodb://localhost:27017,db.example.net:27017/"));
  assert.ok(!isLocalMongoUri("mongodb://localhost@db.example.net/"));
});

test("缺變數就擋", () => {
  const env = { BOT_TOKEN: "x", GUILD_ID: "1", MONGO_URI: "mongodb://localhost/", DEVELOPER_IDS: "2" };
  assert.equal(envProblem(env), null);
  assert.match(envProblem({ ...env, GUILD_ID: "" }) as string, /GUILD_ID/);
});
