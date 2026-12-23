import { displayNameOf } from "../../utils/memberRoles";
import { MessageFlags } from "discord.js";
import {
  BUTTON_PREFIX,
  queryHistory,
  buildContainer,
  parsePagerCustomId
} from "../../features/economy/coinHistory";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function handleCoinHistoryButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton?.()) return;
  const cid = interaction.customId;
  if (!cid?.startsWith(`${BUTTON_PREFIX}_`)) return;
  if (cid.startsWith(`${BUTTON_PREFIX}_noop_`)) return;

  const parsed = parsePagerCustomId(cid);
  if (!parsed) return;

  if (interaction.user.id !== parsed.ownerId) {
    return interaction.reply({
      content: "🚫 這不是你的金流紀錄！請自己呼叫 `/我的金流紀錄`。",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    if (!client.coinTransactionsCollection) {
      return interaction.editReply({ content: "🔧 金幣系統尚未啟動。" });
    }

    const result = await queryHistory(client, {
      userId: parsed.ownerId,
      guildId: interaction.guildId as string,
      direction: parsed.direction,
      category: parsed.category,
      period: parsed.period,
      page: parsed.page,
    });

    const displayName =
      displayNameOf(interaction.member, interaction.user.username);

    const container = buildContainer({
      result,
      filters: {
        period: parsed.period,
        direction: parsed.direction,
        category: parsed.category,
      },
      displayName,
      ownerId: parsed.ownerId,
    });

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  } catch (error) {
    logger.error(`handleCoinHistoryButton:\n${error}\n${errStack(error)}`);
    await interaction
      .editReply({ content: "❌ 翻頁失敗，請重新呼叫 `/我的金流紀錄`。" })
      .catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [`${BUTTON_PREFIX}_`] as const;

export = Object.assign(handleCoinHistoryButton, { customIdPrefixes });
