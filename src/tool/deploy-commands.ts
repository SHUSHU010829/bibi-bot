import { REST, Routes, ApplicationCommandType } from "discord.js";
import { serverId as configServerId } from "../config";

import "colors";
import "dotenv/config";

const commands = [
  {
    name: "儲存到筆記",
    type: ApplicationCommandType.Message,
  },
];

function requiredEnv(value: string | undefined, name: string): string {
  if (!value) {
    console.log(`[FATAL] 缺少環境變數 ${name}，無法註冊指令`.red);
    process.exit(1);
  }
  return value;
}

const botToken = requiredEnv(process.env.BOT_TOKEN, "BOT_TOKEN");
const clientId = requiredEnv(process.env.CLIENT_ID, "CLIENT_ID");
const serverId = requiredEnv(configServerId, "GUILD_ID");

const rest = new REST({ version: "10" }).setToken(botToken);

(async () => {
  try {
    // 先清除所有既有指令
    console.log("🗑️  正在清除所有既有應用程式指令...".yellow);
    await rest.put(
      Routes.applicationGuildCommands(clientId, serverId),
      { body: [] }
    );
    console.log("✅ 既有指令已清除".green);

    // 重新註冊指令
    console.log("正在註冊應用程式指令...".yellow);
    await rest.put(
      Routes.applicationGuildCommands(clientId, serverId),
      { body: commands }
    );
    console.log("✅ 應用程式指令註冊成功！".green);
  } catch (error) {
    console.error(`[ERROR] 註冊指令失敗：${(error as Error).message}`.red);
  }
})();
