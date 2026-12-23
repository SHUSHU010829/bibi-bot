import { MessageFlags } from "discord.js";
import * as eventExchangeService from "../../features/event/eventExchangeService";
import {
  buildExchangeView,
  parseFishSelectId,
  FISH_SELECT_PREFIX
} from "../../features/event/eventExchangeView";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";
import logger = require("../../utils/logger");

// /兌換所 面板上的「依魚種篩選」下拉選單處理器。
// customId = evtxfish_<ownerId>（見 features/event/eventExchangeView.js）。
async function handleEventExchangeFishSelect(client: Client, interaction: StringSelectMenuInteraction) {
  if (!interaction.isStringSelectMenu?.()) return;
  const parsed = parseFishSelectId(interaction.customId || "");
  if (!parsed) return;

  if (interaction.user.id !== parsed.ownerId) {
    return interaction.reply({
      content: "❌ 這不是你的兌換所面板！請自己用 `/兌換所` 開啟。",
      flags: MessageFlags.Ephemeral,
    });
  }

  try {
    const selectedFish = interaction.values?.[0] || "all";
    const { active, items } = await eventExchangeService.listExchanges(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
    });
    const view = buildExchangeView({
      ownerId: interaction.user.id,
      active,
      items,
      selectedFish,
    });
    await interaction.update(view);
  } catch (error) {
    logger.error(`兌換所魚種篩選:\n${error}\n${errStack(error)}`);
    return interaction
      .reply({ content: "🔧 切換失敗，請呼叫舒舒！", flags: MessageFlags.Ephemeral })
      .catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [FISH_SELECT_PREFIX] as const;

export = Object.assign(handleEventExchangeFishSelect, { customIdPrefixes });
