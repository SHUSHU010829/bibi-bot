import { MessageFlags, PermissionFlagsBits } from "discord.js";

import {
  CLOSE_PREFIX,
  isGameRoom,
  closeRoom
} from "../../features/gameRoom/service";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function handleGameRoomButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const cid = interaction.customId || "";
  if (!cid.startsWith(CLOSE_PREFIX)) return;

  try {
    const ownerId = cid.slice(CLOSE_PREFIX.length);
    const isAdmin = interaction.memberPermissions?.has(
      PermissionFlagsBits.Administrator
    );
    if (interaction.user.id !== ownerId && !isAdmin) {
      return interaction.reply({
        content: "🚫 這不是你的遊戲房！",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!isGameRoom(interaction.channelId)) {
      return interaction.reply({
        content: "這間遊戲房已經關閉了。",
        flags: MessageFlags.Ephemeral,
      });
    }

    // 先回覆再封存，避免討論串鎖住後訊息發不出去
    await interaction.reply(
      `🚪 遊戲房已由 <@${interaction.user.id}> 關閉，討論串將鎖定並封存。`
    );
    await closeRoom(client, interaction.channelId, {
      closedBy: interaction.user.id,
      reason: "button",
    });
  } catch (err) {
    logger.error(`handleGameRoomButton:\n${err}\n${errStack(err)}`);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({
          content: "🔧 關房失敗，請呼叫舒舒！",
          flags: MessageFlags.Ephemeral,
        });
      } else {
        await interaction.reply({
          content: "🔧 關房失敗，請呼叫舒舒！",
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (_) { /* noop */ }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [CLOSE_PREFIX] as const;

export = Object.assign(handleGameRoomButton, { customIdPrefixes });
