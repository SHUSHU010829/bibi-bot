import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
  GuildMember,
} from "discord.js";
import { MONEY_EMOJI } from "../../constants/coin";

import { errorContainer } from "../../features/bank/bankView";
import pendingTransferService = require("../../features/economy/pendingTransferService");
import { buildOfferContainer } from "../../features/economy/pendingTransferView";
import type { ChatInputCommandInteraction, Client, Guild, InteractionEditReplyOptions, SendableChannels } from "discord.js";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

function errPayload(opts: Parameters<typeof errorContainer>[0]): InteractionEditReplyOptions {
  return {
    components: [errorContainer(opts)],
    flags: MessageFlags.IsComponentsV2,
  };
}

const command: BibiCommand = {
  channelBuckets: ["general", "marketplace"],
  data: new SlashCommandBuilder()
    .setName("轉帳")
    .setDescription("把金幣轉給其他玩家 💸")
    .setContexts(InteractionContextType.Guild)
    .addUserOption((opt) => opt.setName("對象").setDescription("收款人").setRequired(true))
    .addIntegerOption((opt) =>
      opt
        .setName("金額")
        .setDescription("轉帳金額（手續費另計：>1000 收 3%，否則 1%）")
        .setRequired(true)
        .setMinValue(1),
    )
    .addStringOption((opt) =>
      opt.setName("備註").setDescription("給對方的備註（選填）").setRequired(false).setMaxLength(80),
    )
    .toJSON(),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const target = interaction.options.getUser("對象", true);
      const amount = interaction.options.getInteger("金額", true);
      const note = interaction.options.getString("備註") || "";

      const guild = interaction.guild as Guild;
      // interaction.member 在 guild 快取沒命中時是 APIInteractionGuildMember（沒有 guild / user.id），
      // 收款人也可能已經退出伺服器，兩邊都要拿到真的 GuildMember 才能建立待收。
      const senderMember =
        interaction.member instanceof GuildMember
          ? interaction.member
          : await guild.members.fetch(interaction.user.id).catch(() => null);
      const targetMember = await guild.members.fetch(target.id).catch(() => null);
      if (!senderMember || !targetMember) {
        return interaction.editReply(
          errPayload({
            title: "❌ 找不到伺服器成員",
            detail: targetMember
              ? "讀不到你的伺服器資料，請稍後再試。"
              : `<@${target.id}> 已經不在這個伺服器了，沒辦法轉帳給他。`,
            hint: "對方重新加入後再試，或改用 `/贈送` 送材料。",
          }),
        );
      }
      const res = await pendingTransferService.createCoinOffer(client, {
        senderMember,
        targetMember,
        amount,
        note,
      });

      if (!res.ok) return interaction.editReply(renderError(res));

      const { offer, held } = res;
      const notify = await pendingTransferService.notifyRecipient(client, offer);
      const deliveredLine = await deliverOrFallback(client, interaction, offer, notify);

      return interaction.editReply({
        content:
          `💸 已預扣 **${(held.amount + held.fee).toLocaleString()}** ${MONEY_EMOJI}（本金 ${held.amount.toLocaleString()} + 手續費 ${held.fee.toLocaleString()}），等待 <@${offer.recipient_id}> 收下。\n` +
          `${deliveredLine}\n` +
          `・你的餘額：**${held.senderAfter.toLocaleString()}**\n` +
          `・對方 24 小時內未回覆、或按下拒收，會全額退回（不計入當日額度）。用 \`/信箱 待收\` 查看狀態或取消。`,
        allowedMentions: { users: [] },
      });
    } catch (error) {
      logger.error(`/轉帳:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 轉帳失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;

// DM 成功 → 提示已私訊；DM 失敗 → 退回頻道公開發訊息（含寄件方取消鈕）並提示。
type CoinOffer = Extract<
  Awaited<ReturnType<typeof pendingTransferService.createCoinOffer>>,
  { ok: true }
>["offer"];
type NotifyResult = Awaited<
  ReturnType<typeof pendingTransferService.notifyRecipient>
>;

async function deliverOrFallback(
  client: Client,
  interaction: ChatInputCommandInteraction,
  offer: CoinOffer,
  notify: NotifyResult,
) {
  if (notify.via === "dm") return `・已私訊通知 <@${offer.recipient_id}>。`;
  try {
    // isTextBased() 窄化後仍含沒有 send 的 PartialGroupDMChannel
    const channel = interaction.channel as SendableChannels;
    const msg = await channel.send({
      components: [buildOfferContainer(offer, { includeCancel: true })],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { users: [offer.recipient_id] },
    });
    await pendingTransferService.setOfferMessage(client, offer.offer_id, msg.channelId, msg.id, false);
    return `・對方關閉私訊，已改在此頻道通知 <@${offer.recipient_id}>。`;
  } catch (_) {
    return `・⚠️ 無法私訊也無法在頻道通知對方，請用 \`/信箱 待收\` 取消取回。`;
  }
}

function renderError(
  res: Extract<
    Awaited<ReturnType<typeof pendingTransferService.createCoinOffer>>,
    { ok: false }
  >,
) {
  switch (res.reason) {
    case "disabled_system":
      return "🔧 金幣系統尚未啟動！";
    case "disabled_feature":
      return "🔧 玩家轉帳功能尚未開放。";
    case "no_db":
      return "🔧 金幣系統尚未啟動，請聯絡舒舒！";
    case "tenure_sender":
      return res.message;
    case "no_member":
      return "❌ 找不到該成員，可能已退出伺服器。";
    case "bot":
      return "❌ 不能轉給 bot 啦。";
    case "self":
      return "❌ 不能轉給自己。";
    case "too_many_pending":
      return errPayload({
        title: "📮 待收轉帳太多",
        detail: `你目前有太多筆「等待對方收下」的轉帳（上限 **${res.max}** 筆）。`,
        hint: "等對方收下 / 拒收，或到原訊息按「寄件方取消」取回後再送。",
      });
    case "range": {
      const tierLine = res.limits ? `\n-# 你的信用評等：${res.limits.tier.emoji} ${res.limits.tier.name}（信用分 ${res.limits.score}）` : "";
      return errPayload({
        title: "❌ 超過轉帳上限",
        detail: `單筆金額需在 **${res.min.toLocaleString()}** ~ **${res.max.toLocaleString()}** 之間，你輸入了 **${res.amount.toLocaleString()}**。${tierLine}`,
        hint: "提升信用分可解鎖更高的轉帳上限（用 /銀行 信用 查詢）",
      });
    }
    case "balance":
      return `${MONEY_EMOJI} 餘額不足！本次需要 **${res.need.toLocaleString()}**（金額 ${res.amount.toLocaleString()} + 手續費 ${res.fee.toLocaleString()}），目前 ${res.balance.toLocaleString()}。`;
    case "count":
      return errPayload({
        title: "🔁 今日轉帳次數已用完",
        detail: `今日已轉帳 **${res.countToday} / ${res.dailyCount}** 次。` + (res.limits ? `\n信用評等：${res.limits.tier.emoji} ${res.limits.tier.name}（信用分 ${res.limits.score}）` : ""),
        hint: "次數每日 00:00 重置；提升信用分可增加每日次數（用 /銀行 信用）",
      });
    case "cap": {
      const remain = Math.max(0, res.dailyCap - res.usedToday);
      return errPayload({
        title: "📈 今日轉帳額度已達上限",
        detail:
          `今日已用 **${res.usedToday.toLocaleString()}** / ${res.dailyCap.toLocaleString()}，剩 **${remain.toLocaleString()}**。` +
          (res.commissionToday ? `\n其中委託酬金 ${res.commissionToday.toLocaleString()}。` : ""),
        hint: "額度每日 00:00 重置；提升信用分可提高每日額度（防洗幣機制）",
      });
    }
    case "tenure_recipient": {
      const tail = res.eligibleEpoch ? `\n可收款時間：<t:${res.eligibleEpoch}:R>（<t:${res.eligibleEpoch}:f>）` : "";
      return `❌ 對方加入伺服器尚未滿 **${res.minDays}** 天，無法收款（防小帳洗幣）。${tail}`;
    }
    case "debit":
      return "🔧 轉帳扣款失敗，請稍後再試。";
    case "fee_debit":
      return "🔧 轉帳手續費扣款失敗，已退本金。請稍後再試。";
    // credit_fail 是直接轉帳時代的 reason（現在走待收流程，入帳在 /待收）；保留以防回歸
    case "credit_fail" as string:
      return "🔧 對方入帳失敗，已退款。請稍後再試。";
    default:
      return "🔧 轉帳失敗，請稍後再試。";
  }
}
