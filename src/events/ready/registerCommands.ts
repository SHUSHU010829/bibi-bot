import "colors";
import type { Client, RESTPostAPIChatInputApplicationCommandsJSONBody } from "discord.js";

import { serverId } from "../../config";
import getApplicationCommands = require("../../utils/getApplicationCommands");
import getLocalCommands = require("../../utils/getLocalCommands");
import toCommandJSON = require("../../utils/commandData");

async function registerCommands(client: Client) {
  try {
    console.log("🔄 [COMMAND REGISTRY] Starting command registration...".cyan);
    const localCommands = await getLocalCommands();
    const applicationCommands = await getApplicationCommands(client, serverId);

    // 準備要註冊的指令數據
    const commandsToRegister: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [];

    for (const localCommand of localCommands) {
      const { data, deleted, subcommandOnly } = localCommand;

      // 只作為母指令 subcommand 存在的模組（如 /賭場 底下的遊戲）不獨立註冊
      if (subcommandOnly) continue;

      // 將 SlashCommandBuilder 序列化為純 JSON，確保所有 option 都帶有 type 欄位。
      // /賭場 母指令的 data 本身就是 JSON body（options 由各遊戲動態組出來），
      // 直接呼叫 data.toJSON() 會丟 TypeError 而讓整個註冊迴圈中斷。
      const commandJSON = toCommandJSON(data);
      const commandName = commandJSON.name;

      // 跳過已標記為刪除的指令
      if (deleted) {
        console.log(
          `[COMMAND REGISTRY] Skipping ${commandName} (marked as deleted)`.grey
        );
        continue;
      }

      commandsToRegister.push(commandJSON);
    }

    // 使用批量覆蓋 API - Discord 會自動處理差異（新增/更新/刪除）
    await applicationCommands.set(commandsToRegister);
    console.log(
      `✅ [COMMAND REGISTRY] Successfully registered ${commandsToRegister.length} commands (bulk update)`.green
    );

    commandsToRegister.forEach(cmd => {
      console.log(`   ✓ ${cmd.name}`.grey);
    });
  } catch (error) {
    console.log(
      `[ERROR] An error occurred inside the command registry:\n${error}`.red
    );
    // DiscordAPIError / HTTPError 都可能帶這兩個欄位，所以維持鴨子型別取用，
    // 不用 instanceof 把其中一種擋掉。
    const apiError = error as {
      rawError?: unknown;
      requestBody?: { json?: unknown };
    };
    if (apiError.rawError) {
      console.log(
        `[ERROR] Discord API rawError:\n${JSON.stringify(apiError.rawError, null, 2)}`.red
      );
    }
    if (apiError.requestBody) {
      console.log(
        `[ERROR] Request body json (truncated 4000):\n${JSON.stringify(apiError.requestBody.json).slice(0, 4000)}`.red
      );
    }
  }
}

export = registerCommands;
