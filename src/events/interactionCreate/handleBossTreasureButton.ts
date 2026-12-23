// BOSS 亂入寶箱按鈕
//
// 開寶箱：boss_chest_<bossId>_<treasureId>（公用，先搶先贏，無 owner 鎖）
// 賭局：boss_gtake_ / boss_groll_ <bossId>_<treasureId>_<userId>（owner 鎖，只有戰利品擁有者能操作）
import { MessageFlags } from "discord.js";
import * as bossTreasure from "../../features/boss/bossTreasure";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function handleBossTreasureButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const id = interaction.customId;
  const isOpen = id.startsWith(bossTreasure.PREFIX);
  const isTake = id.startsWith(bossTreasure.TAKE_PREFIX);
  const isRoll = id.startsWith(bossTreasure.ROLL_PREFIX);
  if (!isOpen && !isTake && !isRoll) return;
  try {
    if (isTake) {
      await bossTreasure.resolveGamble(client, interaction, "take");
    } else if (isRoll) {
      await bossTreasure.resolveGamble(client, interaction, "roll");
    } else {
      await bossTreasure.claim(client, interaction);
    }
  } catch (e) {
    logger.error(`[BOSS] 寶箱按鈕處理失敗：${errStack(e) || errMessage(e)}`);
    const payload = {
      content: "❌ 開寶箱時出了點狀況，請稍後再試。",
      flags: MessageFlags.Ephemeral as const,
    };
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload).catch(() => {});
    } else {
      await interaction.reply(payload).catch(() => {});
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  bossTreasure.PREFIX, bossTreasure.TAKE_PREFIX, bossTreasure.ROLL_PREFIX,
] as const;

export = Object.assign(handleBossTreasureButton, { customIdPrefixes });
