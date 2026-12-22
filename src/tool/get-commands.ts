import { REST, Routes, type RESTGetAPIApplicationCommandsResult } from "discord.js";
import { serverId } from "../config";

// serverId 來自 GUILD_ID env；沒設時照舊讓 Discord API 回錯（這是手動跑的工具）。

import "colors";
import "dotenv/config";

const rest = new REST({ version: "10" }).setToken(process.env.BOT_TOKEN as string);

(async () => {
  try {
    console.log("🔍 取得應用程式指令...");
    const commands = (await rest.get(
      Routes.applicationGuildCommands(process.env.CLIENT_ID as string, serverId as string)
    )) as RESTGetAPIApplicationCommandsResult;

    console.log("📋 已註冊指令：");
    console.log(commands.map((cmd) => `- ${cmd.name}`).join("\n"));
  } catch (error) {
    console.error(`❌ 無法取得指令列表：${(error as Error).message}`.red);
  }
})();
