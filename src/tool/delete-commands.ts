import { REST, Routes, type RESTGetAPIApplicationCommandsResult } from "discord.js";
import { serverId } from "../config";

// serverId 來自 GUILD_ID env；沒設時照舊讓 Discord API 回錯（這是手動跑的工具）。

import "colors";
import "dotenv/config";

const rest = new REST({ version: "10" }).setToken(process.env.BOT_TOKEN as string);

(async () => {
  try {
    console.log("🔍 取得所有應用指令...");
    const commands = (await rest.get(
      Routes.applicationGuildCommands(process.env.CLIENT_ID as string, serverId as string)
    )) as RESTGetAPIApplicationCommandsResult;

    console.log(`📋 找到 ${commands.length} 個指令：`);
    console.log(commands.map((cmd) => `${cmd.id}: ${cmd.name}`).join("\n"));

    // 指定要刪除的指令名稱
    const commandToDelete = "儲存到筆記";

    // 找到該指令的 ID
    const command = commands.find((cmd) => cmd.name === commandToDelete);

    if (command) {
      await rest.delete(
        Routes.applicationGuildCommand(
          process.env.CLIENT_ID as string,
          serverId as string,
          command.id
        )
      );
      console.log(`✅ 成功刪除指令：${commandToDelete}`);
    } else {
      console.log(`⚠️ 指令「${commandToDelete}」不存在，無法刪除。`);
    }
  } catch (error) {
    console.error(`❌ 無法刪除指令：${error}`);
  }
})();
