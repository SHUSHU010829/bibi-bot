// /個人設定 面板的按鈕處理器。
// customId 格式：usersettings_<userId>_<action>（見 features/settings/userSettingsView.js）

import { MessageFlags } from "discord.js";

import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import * as userSettings from "../../features/settings/userSettings";
import * as userSettingsView from "../../features/settings/userSettingsView";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function handleUserSettingsButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const parsed = userSettingsView.parseCustomId(interaction.customId);
  if (!parsed) return;
  const { userId: ownerId, action } = parsed;

  if (interaction.user.id !== ownerId) {
    await interaction
      .reply({
        content: "這不是你的個人設定面板！",
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  const rl = consume(interaction.user.id, "btn:userSettings", {
    windowMs: 2000,
    max: 2,
  });
  if (!rl.allowed) {
    await interaction
      .reply({
        content: `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    if (action === "publicProfile") {
      await userSettings.togglePublicProfile(
        client,
        ownerId,
        interaction.guildId as string,
      );
    }

    const container = await userSettingsView.buildContainer(
      client,
      ownerId,
      interaction.guildId as string,
    );
    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    logger.error(`handleUserSettingsButton:\n${err}\n${errStack(err)}`);
    await interaction
      .followUp({
        content: "🔧 切換失敗，請呼叫舒舒！",
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [`${userSettingsView.CUSTOM_ID_PREFIX}_`] as const;

export = Object.assign(handleUserSettingsButton, { customIdPrefixes });
