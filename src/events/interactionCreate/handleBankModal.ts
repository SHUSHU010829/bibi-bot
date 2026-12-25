import { MessageFlags, type Message, type SendableChannels } from "discord.js";

import { coinSystem } from "../../config";
import { ctxOf, renderTab, payload } from "../../features/bank/bankHandlers";
import { submitModal, toInt } from "../../features/bank/bankModals";
import * as pendingTransferService from "../../features/economy/pendingTransferService";
import { buildOfferContainer } from "../../features/economy/pendingTransferView";
import { fmt } from "../../features/bank/bankView";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, ModalSubmitInteraction } from "discord.js";

import { fetchGuildMember } from "../../utils/memberRoles";
import type { LooseResult } from "../../types/serviceResult";
import logger = require("../../utils/logger");

type CoinOfferFail = LooseResult<
  Extract<Awaited<ReturnType<typeof pendingTransferService.createCoinOffer>>, { ok: false }>
>;

function transferNote(res: CoinOfferFail) {
  switch (res.reason) {
    case "tenure_sender":
      return "⚠️ " + (res.message || "你尚未符合轉帳資格");
    case "no_member":
      return "⚠️ 找不到該成員，可能已退出伺服器";
    case "bot":
      return "⚠️ 不能轉給 bot";
    case "self":
      return "⚠️ 不能轉給自己";
    case "range":
      return `⚠️ 單筆需在 ${fmt(res.min)}~${fmt(res.max)} 之間（你輸入 ${fmt(res.amount)}）`;
    case "balance":
      return `⚠️ 餘額不足：需 ${fmt(res.need)}（含手續費 ${fmt(res.fee)}），有 ${fmt(res.balance)}`;
    case "count":
      return `⚠️ 今日轉帳次數已用完（${res.countToday}/${res.dailyCount}），提升信用分可增加次數`;
    case "cap":
      return `⚠️ 今日轉帳額度已達上限（已用 ${fmt(res.usedToday)}/${fmt(res.dailyCap)}${
        res.commissionToday ? `，含委託酬金 ${fmt(res.commissionToday)}` : ""
      }）`;
    case "tenure_recipient":
      return `⚠️ 對方入伺服器未滿 ${res.minDays} 天，無法收款（防洗幣）`;
    case "too_many_pending":
      return `⚠️ 待收轉帳太多（上限 ${res.max} 筆），等對方收下 / 拒收或取消後再送`;
    default:
      return "🔧 轉帳失敗，請稍後再試";
  }
}

// /銀行 Modal 送出：解析輸入 → 呼叫對應動作 → 原地更新 Hub 訊息。
async function handleBankModal(client: Client, interaction: ModalSubmitInteraction) {
  if (!interaction.isModalSubmit?.()) return;
  const cid = interaction.customId;
  if (!cid?.startsWith("bankmodal_")) return;

  const rest = cid.slice("bankmodal_".length);
  const idx = rest.indexOf("_");
  if (idx < 0) return;
  const ownerId = rest.slice(0, idx);
  const key = rest.slice(idx + 1);

  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "🚫 這不是你的銀行操作！",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    if (!coinSystem?.enabled) return interaction.editReply({ content: "🔧 金幣系統尚未啟動。" });
    const ctx = ctxOf(interaction);

    // 轉帳：收款人 id 編在 key（xfer_<targetId>）
    if (key.startsWith("xfer_")) {
      const targetId = key.slice("xfer_".length);
      const amount = toInt(interaction.fields.getTextInputValue("amount"));
      const note = interaction.fields.getTextInputValue("note");
      if (!(amount >= 1)) {
        return interaction.editReply(payload(await renderTab(client, ctx, "overview", "⚠️ 請輸入有效金額")));
      }
      const guild = interaction.guild;
      // 快取沒命中時 interaction.member 是 APIInteractionGuildMember，託管轉帳要讀
      // guild / displayName，必須是真的 GuildMember
      const senderMember = guild
        ? await fetchGuildMember(guild, interaction.member, interaction.user.id)
        : null;
      const targetMember = guild
        ? await guild.members.fetch(targetId).catch(() => null)
        : null;
      if (!senderMember || !targetMember) {
        return interaction.editReply(
          payload(await renderTab(client, ctx, "overview", "⚠️ 找不到成員，可能已退出伺服器")),
        );
      }
      const res = await pendingTransferService.createCoinOffer(client, {
        senderMember,
        targetMember,
        amount,
        note,
      });
      if (!res.ok) {
        return interaction.editReply(payload(await renderTab(client, ctx, "overview", transferNote(res))));
      }

      // 先扣款託管成功 → 優先 DM 收款人；對方關私訊才退回頻道發訊息。
      const { offer, held } = res;
      const notify = await pendingTransferService.notifyRecipient(client, offer);
      let deliveredLine;
      if (notify.via === "dm") {
        deliveredLine = "已私訊通知對方";
      } else {
        let posted: Message | null = null;
        try {
          posted = (await (interaction.channel as SendableChannels | null)?.send({
            components: [buildOfferContainer(offer, { includeCancel: true })],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { users: [offer.recipient_id] },
          })) ?? null;
        } catch (_) {
          posted = null;
        }
        if (!posted) {
          // DM 與頻道都失敗 → 取消並退回，避免款項卡在託管。
          await pendingTransferService.cancelOffer(client, { offerId: offer.offer_id }).catch(() => {});
          return interaction.editReply(
            payload(await renderTab(client, ctx, "overview", "🔧 無法通知對方（私訊關閉且頻道發送失敗），款項已退回。"))
          );
        }
        await pendingTransferService.setOfferMessage(client, offer.offer_id, posted.channelId, posted.id, false);
        deliveredLine = "對方關閉私訊，已改在此頻道通知";
      }

      const note2 = offer.note ? `，備註：${offer.note}` : "";
      return interaction.editReply(
        payload(
          await renderTab(
            client,
            ctx,
            "overview",
            `📮 已送出待收轉帳給 <@${offer.recipient_id}> **${fmt(held.amount)}**（含手續費 ${fmt(held.fee)}，已預扣，餘額 ${fmt(held.senderAfter)}）${note2}。${deliveredLine}；對方 24 小時內未收下會自動退回，被拒收 / 逾時不計入當日額度。用 /信箱 待收 查看狀態。`
          )
        )
      );
    }

    const result = await submitModal(client, ctx, key, interaction);
    // 需要二次確認的動作（提前解約）直接回傳現成 Container。
    if (result.container) return interaction.editReply(payload(result.container));
    const container = await renderTab(client, ctx, result.tab || "overview", result.note);
    return interaction.editReply(payload(container));
  } catch (error) {
    logger.error(`handleBankModal:\n${error}\n${errStack(error)}`);
    await interaction.editReply({ content: "🔧 操作失敗，請稍後再試。" }).catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["bankmodal_"] as const;

export = Object.assign(handleBankModal, { customIdPrefixes });
