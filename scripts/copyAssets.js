// build 的第二段：把 src 底下的 JSON 複製到 dist。
//
// tsc 只會搬「被靜態 require 的 JSON」，兩種情況它看不到：
//   - 動態載入：src/config/survey/templates/*.json（readdirSync + require 組路徑）
//   - 用 fs 讀的：src/data/*.json（dataPaths.js 的預設檔種子）
// 漏掉不會在 build 時報錯，是到正式環境才炸，所以這裡無差別複製全部 JSON
// 並印出數量，build log 一眼就能看出有沒有少。

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const DIST = path.join(ROOT, "dist");

if (!fs.existsSync(DIST)) {
  console.error("[build] dist/ 不存在，先跑 tsc");
  process.exit(1);
}

let copied = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!entry.name.endsWith(".json")) continue;
    const target = path.join(DIST, path.relative(SRC, full));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(full, target);
    copied++;
  }
}

walk(SRC);
console.log(`[build] 複製 ${copied} 個 JSON 到 dist/`);
