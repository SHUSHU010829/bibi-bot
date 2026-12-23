// 背包分類篩選 handler。
// 玩家在 /背包 選單選擇分類後，以 ephemeral update 重新渲染對應區塊。
// customId 格式：backpack_cat_<userId>（StringSelectMenu）

import { displayNameOf } from "../../utils/memberRoles";
import { MessageFlags } from "discord.js";
import { buildBackpackView, BACKPACK_CATEGORIES } from "../../features/shop/backpackView";
import { appendNav } from "../../features/playerStatus/statusNav";
import { deferUpdateSafe } from "../../utils/safeAck";
import type { Client, StringSelectMenuInteraction } from "discord.js";
import logger = require("../../utils/logger");

const PREFIX = "backpack_cat_";

async function handleBackpackFilter(client: Client, interaction: StringSelectMenuInteraction) {
  if (!interaction.isStringSelectMenu()) return;
  const { customId } = interaction;
  if (!customId.startsWith(PREFIX)) return;

  const ownerId = customId.slice(PREFIX.length);
  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "❌ 這不是你的背包！",
      flags: MessageFlags.Ephemeral,
    });
  }

  const category = interaction.values?.[0] || "all";
  const validValues = BACKPACK_CATEGORIES.map((c) => c.value);
  if (!validValues.includes(category)) return;

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    const view = await buildBackpackView(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      displayName:
        displayNameOf(
        interaction.member,
        interaction.user.displayName || interaction.user.username,
      ),
      category,
    });

    appendNav(view, interaction.user.id, "backpack");
    await interaction.editReply(view);
  } catch (err) {
    logger.error(`backpack_cat handler:\n${err}`);
    await interaction.followUp({
      content: "🔧 切換分類失敗，請稍後再試。",
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [PREFIX] as const;

export = Object.assign(handleBackpackFilter, { customIdPrefixes });
