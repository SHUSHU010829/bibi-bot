// 目錄掃描型載入器（eventHandler / getLocalCommands / commandChannelGuard / help）共用的
// 「這個檔案可以被 require 當模組嗎」判斷。規則只能有一份：分散在各處複製時，其中一份
// 一定會漏掉新的副檔名，於是 .d.ts / .js.map / 測試檔會被當成 handler 或指令載入。
// 執行時一律跑編譯後的 dist/（見 docs/TYPESCRIPT_MIGRATION_PLAN.md §7.1），所以這裡只收 .js。
export function isModuleFile(name: string): boolean {
  return (
    name.endsWith(".js") &&
    !name.endsWith(".test.js") &&
    !name.endsWith(".spec.js")
  );
}
