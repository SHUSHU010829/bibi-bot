import type { Client, Guild } from "discord.js";
import { seedGuildMarket } from "../stock/seedService";
import { registerGuildCommands } from "./commandRegistry";
import { isModuleEnabled } from "./service";

/** 加入新伺服器或改了功能開關之後，把指令清單與需要初始化的資料補齊。 */
export async function applySettings(client: Client, guild: Guild): Promise<void> {
  if (isModuleEnabled(guild.id, "stock")) await seedGuildMarket(client, guild.id);
  await registerGuildCommands(guild);
}
