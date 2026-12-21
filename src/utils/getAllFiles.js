// @ts-check
const { readdirSync } = require("fs");
const { join } = require("path");

// 只回傳可以被 require 的模組檔。遷移到 TypeScript 後編譯產物與原始碼會同在一個樹裡，
// 若把 .d.ts / .js.map / 測試檔也掃進來，eventHandler 與 getLocalCommands 會把它們
// 當成 handler 或指令 require 進去（見 docs/TYPESCRIPT_MIGRATION_PLAN.md §4.5）。
const isModuleFile = (name) =>
  name.endsWith(".js") &&
  !name.endsWith(".test.js") &&
  !name.endsWith(".spec.js");

module.exports = (directory, foldersOnly = false) => {
  let filesNames = [];

  const files = readdirSync(directory, { withFileTypes: true });

  for (const file of files) {
    const filePath = join(directory, file.name);

    if (foldersOnly) {
      if (file.isDirectory()) {
        filesNames.push(filePath);
      }
    } else {
      if (file.isFile() && isModuleFile(file.name)) {
        filesNames.push(filePath);
      }
    }
  }

  return filesNames;
};
