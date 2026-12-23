import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import { roleMessageChannelId, roles, roleMessageContent } from "../../config";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

async function sendRoleMessage(client: Client) {
  try {
    const channel = client.channels.cache.get(roleMessageChannelId);
    if (!channel) return;

    const row = new ActionRowBuilder();

    roles.forEach((role) => {
      row.components.push(
        new ButtonBuilder()
          .setCustomId(`role_btn_${role.id}`)
          .setLabel(role.label)
          .setStyle(ButtonStyle.Primary)
      );
    });

    // await channel.send({
    //   content: roleMessageContent,
    //   components: [row],
    // });
  } catch (error) {
    logger.error(`身份訊息無法找到該頻道：\n${error}`);
  }
}

export = sendRoleMessage;
