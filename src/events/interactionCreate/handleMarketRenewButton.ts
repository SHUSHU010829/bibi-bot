import { displayNameOf } from "../../utils/memberRoles";
import { ContainerBuilder, TextDisplayBuilder, MessageFlags } from "discord.js";
import * as marketplaceService from "../../features/marketplace/marketplaceService";
import { RENEW_PREFIX } from "../../features/marketplace/marketplaceView";
import { COIN_EMOJI } from "../../constants/coin";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

// customId：market_renew_<ownerId>_<guildId>_<listingId>_<days>
// 續租按鈕會出現在到期 DM 中，DM 沒有 guildId，故把 guildId 一併編進 customId。

function card(color: number, text: string) {
  return new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}

async function handleMarketRenewButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const cid = interaction.customId || "";
  if (!cid.startsWith(RENEW_PREFIX)) return;

  try {
    const [ownerId, guildId, listingId, daysRaw] = cid.slice(RENEW_PREFIX.length).split("_");
    if (interaction.user.id !== ownerId) {
      return interaction.reply({ content: "這不是你的掛單！", flags: MessageFlags.Ephemeral });
    }
    const days = parseInt(daysRaw, 10);

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await marketplaceService.renewListing(client, {
      listingId,
      guildId,
      userId: ownerId,
      username: displayNameOf(interaction.member, interaction.user.username),
      days,
      member: interaction.member,
    });

    if (!result.ok) {
      const shortfall = result.reason === "insufficient_fee" ? result : null;
      const msgs = {
        not_found: "❌ 這張掛單已結算或不存在，無法續租。",
        not_owner: "❌ 這不是你的掛單。",
        insufficient_fee: `💰 續租費不足！需要 **${(shortfall?.need || 0).toLocaleString()}** ${COIN_EMOJI}，你目前 **${(shortfall?.balance || 0).toLocaleString()}** ${COIN_EMOJI}。\n-# 補足金幣後再點續租。`,
        bad_days: "❌ 續租天數無效。",
        grant_failed: "🔧 扣費失敗，請稍後再試。",
        race: "⚡ 掛單狀態剛好改變，請重試。",
        disabled: "🔧 市集暫時無法使用。",
      };
      return interaction.editReply({
        components: [card(0xe74c3c, `# ❌ 續租失敗\n${msgs[result.reason] || "🔧 續租失敗，請稍後再試。"}`)],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    const expiresEpoch = Math.floor(new Date(result.expiresAt).getTime() / 1000);
    return interaction.editReply({
      components: [
        card(
          0x2ecc71,
          `# ♻️ 續租成功\n` +
            `掛單 **#${result.listing.listing_id}** 已延長 **${result.days}** 天\n` +
            `費用 **${result.fee.toLocaleString()}** ${COIN_EMOJI}\n` +
            `新截止：<t:${expiresEpoch}:R>（<t:${expiresEpoch}:f>）`,
        ),
      ],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (error) {
    logger.error(`handleMarketRenewButton:\n${error}\n${errStack(error)}`);
    const payload = { content: "🔧 續租失敗，請呼叫舒舒！" };
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(payload).catch(() => {});
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [RENEW_PREFIX] as const;

export = Object.assign(handleMarketRenewButton, { customIdPrefixes });
