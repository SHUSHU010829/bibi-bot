// 農場陷阱的開關（/背包 農場頁）。只改這顆按鈕，不重建整個背包。
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client } from "discord.js";
import * as farmService from "../../features/farm/farmService";
import * as trapTiers from "../../features/farm/trapTiers";
import { TRAP_TOGGLE_PREFIX, trapToggleLabel } from "../../features/farm/trapToggle";
import { errorContainer, v2Ephemeral } from "../../features/town/uiCommon";
import { consume } from "../../utils/rateLimiter";
import { repaintToggleButton } from "../../utils/repaintToggleButton";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

async function handleTrapToggle(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  if (!interaction.customId.startsWith(TRAP_TOGGLE_PREFIX)) return;
  if (interaction.user.id !== interaction.customId.slice(TRAP_TOGGLE_PREFIX.length)) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的陷阱", "只有背包主人能開關。", "打 /背包 開自己的。")));
  }
  const rl = consume(interaction.user.id, "btn:trapToggle", { windowMs: 1000, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }
  if (!(await deferUpdateSafe(interaction))) return;
  try {
    const on = await farmService.toggleTraps(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
    });
    const { components } = repaintToggleButton(interaction.message, interaction.customId, trapToggleLabel(on), on);
    await interaction.editReply({ components, flags: MessageFlags.IsComponentsV2 });
    await interaction.followUp({
      content: on
        ? `🪤 陷阱已打開。${trapTiers.rewardText()}。`
        : "🪤 陷阱已關閉，不會再消耗。怪物來了要自己打，打贏拿全部的逼幣和材料。",
      flags: MessageFlags.Ephemeral,
    });
  } catch (error) {
    logger.error(`handleTrapToggle: ${error}\n${errStack(error)}`);
    await interaction
      .followUp(v2Ephemeral(errorContainer("沒有切換成功", "陷阱維持原本的狀態。", "重開 /背包 再試一次。")))
      .catch(() => {});
  }
}

handleTrapToggle.customIdPrefixes = [TRAP_TOGGLE_PREFIX];

export = handleTrapToggle;
