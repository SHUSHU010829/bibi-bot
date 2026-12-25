// /吃什麼 回覆下方的按鈕：
//   foodmenu_list_<類別|all>  食物清單
//   foodmenu_rank_<類別|all>  熱門排行榜
//   foodmenu_stores           飲料店清單
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, ChatInputCommandInteraction, Client } from "discord.js";

import listHandler = require("../../features/food/handlers/list");
import rankingHandler = require("../../features/food/handlers/ranking");
import storesHandler = require("../../features/food/handlers/stores");
import { consume } from "../../utils/rateLimiter";

const HANDLERS: Record<string, typeof listHandler.run> = {
  list: listHandler.run,
  rank: rankingHandler.run,
  stores: storesHandler.run,
};

async function handleFoodMenuButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton() || !interaction.customId.startsWith("foodmenu_")) return;

  const [, view, category] = interaction.customId.split("_");
  const handler = HANDLERS[view];
  if (!handler) return;

  const rl = consume(interaction.user.id, "btn:foodmenu", { windowMs: 3000, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({
      content: `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
      flags: MessageFlags.Ephemeral,
    });
  }

  // 清單與排行榜讀的是指令參數，按鈕沒有參數，補上同樣的介面
  Object.defineProperty(interaction, "options", {
    value: {
      getString: () => (category && category !== "all" ? category : null),
      getInteger: () => null,
    },
  });
  await handler(client, interaction as unknown as ChatInputCommandInteraction);
}

const customIdPrefixes = ["foodmenu_"] as const;

export = Object.assign(handleFoodMenuButton, { customIdPrefixes });
