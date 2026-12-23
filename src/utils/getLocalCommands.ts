import { join } from "path";
import type { BibiCommand } from "../types/command";
import getAllFiles = require("./getAllFiles");
import loadModule = require("./loadModule");

// 目錄掃描 + require 的結果快取一份。指令檔不會在執行期增減，但這支在
// chatInputCommandValidator / autocompleteHandler 裡是「每一次互動都呼叫一次」，
// 掃 11 個資料夾 + 111 次 require 完全是白工。
let cached: BibiCommand[] | null = null;

function loadAll(): BibiCommand[] {
  const localCommands: BibiCommand[] = [];
  const commandCategories = getAllFiles(join(__dirname, "..", "commands"), true);

  for (const commandCategory of commandCategories) {
    const commandFiles = getAllFiles(commandCategory);

    for (const commandFile of commandFiles) {
      localCommands.push(loadModule(commandFile));
    }
  }

  return localCommands;
}

// exceptions 原本比對的是 `commandObject.name`，但指令模組匯出的是 { data, run }，
// 頂層沒有 name（`.js` 時期是 any 所以沒人發現），等於這個參數一直沒作用。
// 目前沒有任何呼叫端傳它，這裡改成比對指令真正的名稱 data.name。
function getLocalCommands(exceptions: string[] = []): BibiCommand[] {
  cached ??= loadAll();
  if (!exceptions.length) return cached.slice();
  return cached.filter((commandObject) => !exceptions.includes(commandObject.data.name));
}

export = getLocalCommands;
