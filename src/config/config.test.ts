import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import * as config from "./index";

// src/config/index.ts 把每個 JSON 區塊的頂層 key 逐一列出來當具名 export。
// 新增區塊卻忘了加進去的話，讀取端會報 TS2305，但「某個 JSON 多了一個頂層 key」
// 不會有人發現 —— 這支測試就是守這件事。
test("每個 config JSON 的頂層 key 都有被 index.ts 匯出", () => {
  const dir = __dirname;
  const indexSource = fs.readFileSync(
    path.join(dir, "..", "..", "src", "config", "index.ts"),
    "utf8",
  );
  const exported = new Set(Object.keys(config));

  const missing: string[] = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    // 只檢查 index.ts 真的有 import 的區塊；server.json 之類被別的模組再加工的不算。
    if (!indexSource.includes(`"./${file}"`)) continue;
    // voting.json 整包當一個 `voting` key 匯出（不是展開），所以它的頂層 key 不必各自匯出。
    if (file === "voting.json") continue;
    const block = JSON.parse(
      fs.readFileSync(path.join(dir, file), "utf8"),
    ) as Record<string, unknown>;
    for (const key of Object.keys(block)) {
      if (!exported.has(key)) missing.push(`${file} → ${key}`);
    }
  }

  assert.deepEqual(
    missing,
    [],
    `這些 config key 沒有從 src/config/index.ts 匯出：\n${missing.join("\n")}`,
  );
});

test("server.json 的頂層 key 也都有被匯出", () => {
  const block = JSON.parse(
    fs.readFileSync(path.join(__dirname, "server.json"), "utf8"),
  ) as Record<string, unknown>;
  const exported = new Set(Object.keys(config));
  for (const key of Object.keys(block)) {
    assert.ok(
      exported.has(key),
      `server.json 的 ${key} 沒有從 src/config/index.ts 匯出`,
    );
  }
});
