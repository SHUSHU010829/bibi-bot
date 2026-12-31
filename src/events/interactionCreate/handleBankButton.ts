import { MessageFlags } from "discord.js";

import { coinSystem, bank } from "../../config";
import * as goldService from "../../features/bank/goldService";
import * as loanService from "../../features/bank/loanService";
import * as depositService from "../../features/bank/depositService";
import { ctxOf, renderTab, payload } from "../../features/bank/bankHandlers";
import { buildModal, buildTransferModal } from "../../features/bank/bankModals";
import { fmt } from "../../features/bank/bankView";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, StringSelectMenuInteraction, UserSelectMenuInteraction } from "discord.js";
import logger = require("../../utils/logger");


// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
// /銀行 Hub 的下拉導覽、使用者選擇與快捷按鈕：全部原地更新同一則 ephemeral 訊息。
async function handleBankButton(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction | UserSelectMenuInteraction) {
  const isButton = interaction.isButton?.();
  const isSelect = interaction.isStringSelectMenu?.();
  const isUserSelect = interaction.isUserSelectMenu?.();
  if (!isButton && !isSelect && !isUserSelect) return;
  const cid = interaction.customId;
  if (!cid?.startsWith("bank_")) return;

  const rest = cid.slice(5);
  const idx = rest.indexOf("_");
  if (idx < 0) return;
  const ownerId = rest.slice(0, idx);
  const action = rest.slice(idx + 1);

  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "🚫 這不是你的銀行帳戶！請自己呼叫 `/銀行`。",
      flags: MessageFlags.Ephemeral,
    });
  }

  // 開啟 Modal 的回應：showModal 必須是第一個回應，不能先 deferUpdate。
  if (isButton && action.startsWith("open_")) {
    const modal = buildModal(ownerId, action.slice(5));
    if (!modal) return;
    return (interaction as ButtonInteraction).showModal(modal).catch((e) => {
      logger.error(`handleBankButton showModal: ${e.message}`);
    });
  }
  // 選定收款人 → 跳出轉帳金額 Modal
  if (isUserSelect && action === "xferuser") {
    const targetId = (interaction as UserSelectMenuInteraction).values?.[0];
    if (!targetId) return;
    return (interaction as UserSelectMenuInteraction)
      .showModal(buildTransferModal(ownerId, targetId)).catch((e) => {
      logger.error(`handleBankButton transfer modal: ${e.message}`);
    });
  }

  if (!(await deferUpdateSafe(interaction))) return;
  const ctx = ctxOf(interaction);
  const uLabel = bank?.gold?.unitLabel || "克";

  const show = (tab: string, note?: string | null) => renderTab(client, ctx, tab, note).then((c) => interaction.editReply(payload(c)));

  try {
    if (!coinSystem?.enabled) return show("overview", "🔧 金幣系統尚未啟動");

    // 下拉導覽
    if (isSelect && action === "nav") {
      const tab = (interaction as StringSelectMenuInteraction).values?.[0] || "overview";
      return show(tab);
    }

    // 開啟轉帳頁（選收款人）
    if (action === "xferstart") return show("transfer");

    // 定存分頁
    if (action.startsWith("deppage_")) {
      ctx.page = parseInt(action.slice("deppage_".length), 10) || 0;
      return show("deposit");
    }

    // 賣出全部黃金
    if (action === "goldsellall") {
      const holding = await goldService.getHolding(client, ctx.userId, ctx.guildId);
      if (holding <= 0) return show("gold", "⚠️ 金庫沒有黃金可賣");
      const res = await goldService.sell(client, { ...ctx, units: holding });
      if (!res.ok) return show("gold", "🔧 賣出失敗，請稍後再試");
      const pnl = res.pnl;
      const pnlStr = typeof pnl === "number"
        ? pnl > 0 ? `，賺 📈 +${fmt(pnl)} 幣` : pnl < 0 ? `，賠 📉 −${fmt(Math.abs(pnl))} 幣` : "，打平"
        : "";
      return show("gold", `✅ 已賣出全部 **${fmt(res.units)}** ${uLabel}（+${fmt(res.gain)} 幣${pnlStr}）${res.taperNote ? `\n${res.taperNote}` : ""}`);
    }

    // 一鍵還清貸款
    if (action.startsWith("loanrepay_")) {
      const loanId = action.slice("loanrepay_".length);
      const res = await loanService.repay(client, { ...ctx, loanId });
      if (!res.ok) {
        if (res.reason === "notfound") return show("loan", "⚠️ 這筆貸款已不存在或已還清");
        if (res.reason === "wallet")
          return show("loan", `⚠️ 餘額不足！還清需要 **${fmt(res.outstanding)}**，錢包只有 ${fmt(res.wallet)}（可用 /銀行 貸款 還款 部分還款）`);
        return show("loan", "🔧 還款失敗，請稍後再試");
      }
      if (!res.cleared) return show("loan", `✅ 已還款 **${fmt(res.pay)}**，尚欠 **${fmt(res.remaining)}**`);
      return show("loan", res.creditGain > 0
        ? `✅ 貸款 \`${loanId}\` 已全部還清！信用分 +${res.creditGain} 📈`
        : `✅ 貸款 \`${loanId}\` 已全部還清！\n-# 持有未滿 ${loanService.cfg().creditMinHoldDays ?? 0} 天，本次未累積信用分`);
    }

    // 取消提前解約
    if (action === "depclaimcancel") {
      return show("deposit", "↩️ 已取消，存單仍在鎖定中");
    }

    // 提前解約確認：玩家已看過扣違約金＋信用分的警示，這裡才真正執行。
    if (action.startsWith("depclaimconfirm_")) {
      const depositId = action.slice("depclaimconfirm_".length);
      const res = await depositService.claim(client, { ...ctx, depositId });
      if (!res.ok) {
        if (res.reason === "claimed") return show("deposit", "⚠️ 此存單已領過");
        if (res.reason === "notfound") return show("deposit", "⚠️ 找不到此存單");
        return show("deposit", "🔧 領回失敗，請稍後再試");
      }
      if (res.matured) {
        return show("deposit", `✅ 已領回 \`${depositId}\`：本金 ${fmt(res.principal)}＋息 ${fmt(res.interest)} = **${fmt(res.payout)}**`);
      }
      const creditNote = res.creditPenalty > 0 ? `，信用分 −${res.creditPenalty}` : "";
      return show("deposit", `⚠️ 已提前解約 \`${depositId}\`：扣違約金 ${fmt(res.penaltyAmount)}，實領 **${fmt(res.payout)}**${creditNote}`);
    }

    // 領回到期定存
    if (action.startsWith("depclaim_")) {
      const depositId = action.slice("depclaim_".length);
      const res = await depositService.claim(client, { ...ctx, depositId });
      if (!res.ok) return show("deposit", "⚠️ 此存單無法領回（可能已領過）");
      return show("deposit", `✅ 已領回 \`${depositId}\`：**${fmt(res.payout)}**（本金 ${fmt(res.principal)}＋息 ${fmt(res.interest)}）`);
    }

    // 領回到期黃金定存
    if (action.startsWith("goldclaim_")) {
      const depositId = action.slice("goldclaim_".length);
      const res = await goldService.claimTerm(client, { ...ctx, depositId });
      if (!res.ok) {
        if (res.reason === "loan_frozen")
          return show("gold", `🔒 有逾期貸款未清（待還 ${fmt(res.block.outstanding)}），領回暫停。請先到貸款頁還款`);
        return show("gold", "⚠️ 此黃金存單無法領回（可能已領過）");
      }
      if (res.overflowUnits > 0) {
        return show(
          "gold",
          `✅ 黃金定存到期領回 **${fmt(res.payoutUnits)}** ${uLabel}，金庫只放得下 **${fmt(res.storedUnits)}** ${uLabel}\n` +
            `🪙 超出容量的 **${fmt(res.overflowUnits)}** ${uLabel}已按賣出價折現 **+${fmt(res.overflowGain)}** 幣入錢包\n` +
            `-# 金庫上限 ${fmt(res.capacity)} ${uLabel}（提升信用評等可擴充）；留在錢包的部分會計入每週財富稅`,
        );
      }
      return show("gold", `✅ 黃金定存到期領回 **${fmt(res.payoutUnits)}** ${uLabel}`);
    }
  } catch (error) {
    logger.error(`handleBankButton:\n${error}\n${errStack(error)}`);
    await interaction.editReply({ content: "🔧 操作失敗，請稍後再試。" }).catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["bank_"] as const;

export = Object.assign(handleBankButton, { customIdPrefixes });
