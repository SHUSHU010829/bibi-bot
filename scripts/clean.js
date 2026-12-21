// 砍掉 dist/（含 tsbuildinfo）。tsc 的 incremental 快取如果留著、dist 卻被手動刪掉，
// tsc 會判定「沒有任何檔案變更」而一個檔案都不產出並正常退出 —— 連快取一起砍才安全。
const fs = require("fs");
const path = require("path");

const dist = path.join(__dirname, "..", "dist");
fs.rmSync(dist, { recursive: true, force: true });
console.log("[build] 已清空 dist/");
