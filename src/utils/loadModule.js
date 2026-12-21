// @ts-check
// 動態載入「一個檔案 = 一個 handler / 一個指令」的模組。
//
// 遷移到 TypeScript 時，`export default handler` 編譯出來是 `{ __esModule: true,
// default: handler }`，而不是 handler 本身。各個 loader 判斷的是
// `typeof mod === "function"` 或 `mod?.data?.name`，所以 handler 會整個不被執行、
// 指令會從 /help 與頻道判斷裡消失，而且完全不報錯。這裡統一把 default 拆出來，
// 讓兩種寫法都能載入。
//
// 慣例仍是 `export =`（見 docs/TYPESCRIPT_MIGRATION_PLAN.md §4.5）；這支只是安全網。

module.exports = function loadModule(filePath) {
  const mod = require(filePath);
  if (mod && mod.__esModule && mod.default !== undefined) return mod.default;
  return mod;
};
