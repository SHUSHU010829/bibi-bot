// 每個伺服器各自註冊指令：關掉的功能不會出現在指令選單。
import type { Client, Guild, RESTPostAPIChatInputApplicationCommandsJSONBody } from "discord.js";
import getLocalCommands = require("../../utils/getLocalCommands");
import toCommandJSON = require("../../utils/commandData");
import logger = require("../../utils/logger");
import { errMessage } from "../../utils/errorInfo";
import { hiddenSubcommands, isCommandEnabled } from "./service";

const commandIds = new Map<string, Map<string, string>>();

export function commandsForGuild(guildId: string): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return getLocalCommands()
    // 只作為母指令 subcommand 存在的模組（如 /賭場 底下的遊戲）不獨立註冊
    .filter((command) => !command.subcommandOnly && !command.deleted)
    // 一律走 toCommandJSON：母指令的 data 本身就是 JSON，沒有 toJSON()
    .map((command) => toCommandJSON(command.data))
    .filter((json) => isCommandEnabled(guildId, json.name))
    .map((json) => {
      const hidden = hiddenSubcommands(guildId, json.name);
      return hidden.length
        ? { ...json, options: json.options?.filter((o) => !hidden.includes(o.name)) }
        : json;
    });
}

export async function registerGuildCommands(guild: Guild): Promise<number> {
  const commands = commandsForGuild(guild.id);
  // 批量覆蓋 - Discord 會自動處理差異（新增/更新/刪除）
  const registered = await guild.commands.set(commands);
  commandIds.set(guild.id, new Map(registered.map((c) => [c.name, c.id])));
  logger.info(`✅ [COMMAND REGISTRY] ${guild.name} 註冊 ${commands.length} 個指令`);
  return commands.length;
}

/** 指令名稱 -> ID。有 ID 才能寫成可點擊的 </指令:ID>。 */
export async function guildCommandIds(guild: Guild | null): Promise<Map<string, string> | null> {
  if (!guild) return null;
  const cached = commandIds.get(guild.id);
  if (cached) return cached;
  try {
    const registered = await guild.commands.fetch();
    if (!registered?.size) return null;
    const ids = new Map(registered.map((c) => [c.name, c.id] as const));
    commandIds.set(guild.id, ids);
    return ids;
  } catch (err) {
    logger.warn(`無法取得指令 ID: ${errMessage(err)}`);
    return null;
  }
}
