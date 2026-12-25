import type { Client, Guild } from "discord.js";
import { seedGuildMarket } from "../stock/seedService";
import { registerGuildCommands } from "./commandRegistry";
import { isModuleEnabled } from "./service";

// 上次套用失敗的伺服器。指令清單沒有變也要重試，否則選單會一直停在舊的。
const pending = new Set<string>();

export const needsApply = (guildId: string): boolean => pending.has(guildId);

/** 加入新伺服器或改了功能開關之後，把指令清單與需要初始化的資料補齊。 */
export async function applySettings(client: Client, guild: Guild): Promise<void> {
  pending.add(guild.id);
  if (isModuleEnabled(guild.id, "stock")) await seedGuildMarket(client, guild.id);
  await registerGuildCommands(guild);
  pending.delete(guild.id);
}
