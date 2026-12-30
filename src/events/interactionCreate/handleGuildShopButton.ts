// 公會商店按鈕（customId = gshop_<ownerId>_open｜gshop_<ownerId>_buy_<offerId>）
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client } from "discord.js";

import * as shop from "../../features/guildClub/shop/guildShopService";
import { GUILD_SHOP_PREFIX, buildBought, buildShop } from "../../features/guildClub/shop/guildShopView";
import { isGuildShopLive } from "../../features/guildClub/shop/shelf";
import { errorContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe, deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const problem = (p: shop.Problem) => errorContainer(p.title, p.detail, p.hint);

async function handleGuildShopButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton() || !interaction.customId.startsWith(GUILD_SHOP_PREFIX)) return;
  const [ownerId, action, ...rest] = interaction.customId.slice(GUILD_SHOP_PREFIX.length).split("_");
  if (interaction.user.id !== ownerId) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的面板", "只有開這個面板的人能按。", "打 /公會 資訊 開自己的。")));
  }
  if (!isGuildShopLive()) {
    return interaction.reply(v2Ephemeral(errorContainer("公會商店還沒開張", "目前還不能買東西。", "開張時會公告。")));
  }
  if (!consume(interaction.user.id, "btn:guildShop", { windowMs: 1000, max: 1 }).allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }

  const actor = {
    userId: ownerId,
    guildId: interaction.guildId as string,
    username: interaction.user.username,
    member: interaction.member,
  };
  const panel = async () => {
    const loaded = await shop.getState(client, actor.userId, actor.guildId);
    return loaded.ok ? buildShop(actor.userId, loaded.state) : problem(loaded.problem);
  };

  try {
    if (action === "open") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      return await interaction.editReply(v2(await panel()));
    }
    if (action !== "buy") return;
    if (!(await deferUpdateSafe(interaction))) return;
    const result = await shop.buy(client, actor, rest.join("_"));
    await interaction.editReply(v2(await panel()));
    await interaction.followUp(v2Ephemeral(result.ok ? buildBought(actor.userId, result) : problem(result.problem)));
  } catch (error) {
    logger.error(`handleGuildShopButton ${action}:\n${errStack(error)}`);
    const view = v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "先看 /銀行 的餘額，再重新打開公會商店。"));
    await (interaction.deferred || interaction.replied ? interaction.followUp(view) : interaction.reply(view)).catch(() => {});
  }
}

handleGuildShopButton.customIdPrefixes = [GUILD_SHOP_PREFIX];

export = handleGuildShopButton;
