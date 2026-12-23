// 狀態面板分類下拉切換：customId 為 pStatSec_<userId>，value 為 section id。
import { displayNameOf } from "../../utils/memberRoles";
import { MessageFlags } from "discord.js";

import { buildStatusView } from "../../features/buff/buffView";
import {
  appendNav,
  SEC_PREFIX,
  SECTIONS
} from "../../features/playerStatus/statusNav";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";
import logger = require("../../utils/logger");

async function handlePlayerStatusSection(client: Client, interaction: StringSelectMenuInteraction) {
  if (!interaction.isStringSelectMenu?.()) return;
  const { customId } = interaction;
  if (!customId || !customId.startsWith(SEC_PREFIX)) return;

  const ownerId = customId.slice(SEC_PREFIX.length);
  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "❌ 這不是你的狀態面板！",
      flags: MessageFlags.Ephemeral,
    });
  }

  const section = interaction.values?.[0];
  if (!SECTIONS.some((s) => s.id === section)) return;

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    const view = await buildStatusView(client, {
      userId: ownerId,
      guildId: interaction.guildId as string,
      member: interaction.member,
      displayName:
        displayNameOf(
        interaction.member,
        interaction.user.displayName || interaction.user.username,
      ),
      section,
    });
    appendNav(view, ownerId, "buff");
    await interaction.editReply(view);
  } catch (err) {
    logger.error(`pStatSec handler:\n${err}\n${errStack(err)}`);
    await interaction.followUp({
      content: "🔧 切換失敗，請稍後再試。",
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [SEC_PREFIX] as const;

export = Object.assign(handlePlayerStatusSection, { customIdPrefixes });
