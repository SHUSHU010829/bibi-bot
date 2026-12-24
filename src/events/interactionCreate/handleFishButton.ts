// 釣魚系統按鈕處理器（Phase S4）
//
// 支援的 customId：
//   fish_sell_<ownerId>_<fishKey>   — 從 /釣魚 或 /魚袋 的結果直接賣掉一種魚（全部）
//   fish_bag_<ownerId>              — 顯示目前魚袋（ephemeral follow-up）

import { displayNameOf } from "../../utils/memberRoles";
import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags
} from "discord.js";

import { fishing } from "../../config";
import { getFishingProfile } from "../../features/fishing/fishService";
import { buildBackpackView } from "../../features/shop/backpackView";
import grantCoins = require("../../features/economy/grantCoins");
import { deferReplySafe } from "../../utils/safeAck";
import { COIN_EMOJI } from "../../constants/coin";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");
import { applySellTaper } from "../../features/town/sellTaper";
const SELL_PREFIX = "fish_sell_";
const BAG_PREFIX  = "fish_bag_";

async function handleFishButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const { customId } = interaction;

  // ── 賣魚按鈕 ─────────────────────────────────────────────
  if (customId.startsWith(SELL_PREFIX)) {
    const rest = customId.slice(SELL_PREFIX.length);
    const sepIdx = rest.indexOf("_");
    if (sepIdx < 0) return;
    const ownerId = rest.slice(0, sepIdx);
    const fishKey = rest.slice(sepIdx + 1);

    if (interaction.user.id !== ownerId) {
      return interaction.reply({
        content: "❌ 這不是你的魚袋！",
        flags: MessageFlags.Ephemeral,
      });
    }

    const fishDef = fishing?.fish?.[fishKey as keyof typeof fishing.fish];
    if (!fishDef) return;

    if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

    try {
      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const profile = await getFishingProfile(client, userId, guildId);
      const fishBag = profile.fish_bag || {};
      const have = fishBag[fishKey as keyof typeof fishBag] || 0;

      if (have <= 0) {
        return interaction.editReply(
          `❌ 魚袋裡已經沒有 ${fishDef.emoji} **${fishDef.name}** 了！`
        );
      }

      const gross = fishDef.price * have;

      await client.miningProfilesCollection.updateOne(
        { userId, guildId },
        {
          $inc: { [`fish_bag.${fishKey}`]: -have },
          $set: { updatedAt: new Date() },
        }
      );

      const { total, note: taperNote } = await applySellTaper(client, userId, guildId, `fish_${fishKey}`, gross);
      const grant = await grantCoins(client, {
        userId,
        guildId,
        username: interaction.user.username,
        amount: total,
        source: "fish_sell",
        member: interaction.member,
        meta: { fish: fishKey, qty: have },
      });

      const balance = grant?.doc?.totalCoins ?? 0;
      const granted = grant?.granted ?? total;
      const bonusLine = granted > total
        ? `\n-# 含倍率加成（基礎 ${total.toLocaleString()} → 實得 ${granted.toLocaleString()}）`
        : "";

      const container = new ContainerBuilder()
        .setAccentColor(0x2ecc71)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `${fishDef.emoji} **${fishDef.name}** ×${have} 賣出！\n` +
            `${COIN_EMOJI} **+${granted.toLocaleString()} 幣**（單價 ${fishDef.price} 幣）${bonusLine}\n` +
            `餘額：${balance.toLocaleString()} 幣` +
            (taperNote ? `\n${taperNote}` : "")
          )
        );

      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });

    } catch (err) {
      logger.error(`fish_sell button:\n${err}`);
      await interaction.editReply("🔧 賣魚失敗，請稍後再試。").catch(() => {});
    }
    return;
  }

  // ── 查看背包（釣魚分類）按鈕 ──────────────────────────────
  if (customId.startsWith(BAG_PREFIX)) {
    const ownerId = customId.slice(BAG_PREFIX.length);
    if (interaction.user.id !== ownerId) {
      return interaction.reply({
        content: "❌ 這不是你的背包！",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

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
        category: "fish",
      });
      await interaction.editReply(view);
    } catch (err) {
      logger.error(`fish_bag button:\n${err}`);
      await interaction.editReply("🔧 查詢失敗，請稍後再試。").catch(() => {});
    }
    return;
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [SELL_PREFIX, BAG_PREFIX] as const;

export = Object.assign(handleFishButton, { customIdPrefixes });
