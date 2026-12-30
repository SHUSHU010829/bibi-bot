import { MessageFlags } from "discord.js";
import type { Client, Guild } from "discord.js";
import { applySettings } from "../../features/guildSettings/applySettings";
import { isServedGuild } from "../../features/guildSettings/service";
import { buildJoinContainer } from "../../features/guildSettings/view";
import logger = require("../../utils/logger");

async function setupGuild(client: Client, guild: Guild) {
  if (!isServedGuild(guild.id)) {
    logger.info(`[GUILD] 加入未開放的伺服器 ${guild.name}（${guild.id}），不註冊指令`);
    return;
  }
  await applySettings(client, guild);
  await guild.systemChannel
    ?.send({ components: [buildJoinContainer(guild.id)], flags: MessageFlags.IsComponentsV2 })
    .catch((e) => logger.warn(`[GUILD] ${guild.name} 歡迎訊息發送失敗：${e.message}`));
  logger.info(`[GUILD] 已設定新伺服器 ${guild.name}（${guild.id}）`);
}

export = setupGuild;
