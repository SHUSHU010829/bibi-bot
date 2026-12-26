import { MessageFlags } from "discord.js";
import { marketplace } from "../../config";
import * as listingConfirm from "../../features/marketplace/listingConfirm";
import * as marketplaceService from "../../features/marketplace/marketplaceService";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, ModalSubmitInteraction, SendableChannels } from "discord.js";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");


// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
const {
  CONFIRM_PREFIX,
  EDIT_PREFIX,
  CANCEL_PREFIX,
  EDIT_MODAL_PREFIX,
} = listingConfirm;

const V2 = MessageFlags.IsComponentsV2;

function parseOwnerToken(cid: string, prefix: string) {
  const rest = cid.slice(prefix.length);
  const i = rest.indexOf("_");
  if (i < 0) return null;
  return { ownerId: rest.slice(0, i), token: rest.slice(i + 1) };
}

function notOwner(interaction: ButtonInteraction | ModalSubmitInteraction) {
  return interaction.reply({ content: "🚫 這不是你的上架確認！", flags: MessageFlags.Ephemeral });
}

function expired(interaction: ButtonInteraction | ModalSubmitInteraction, viaModal?: boolean) {
  const container = listingConfirm.simpleContainer(
    0x95a5a6,
    "# ⌛ 確認已逾時\n這筆上架預覽已失效，請重新用 `/市集` 指令上架。",
  );
  if (viaModal) return interaction.reply({ components: [container], flags: V2 | MessageFlags.Ephemeral });
  // 非 modal 路徑一定是按鈕（modal 走上面那條）
  return (interaction as ButtonInteraction).update({ components: [container], flags: V2 });
}

// /市集 上架二次確認：確認上架 / 改價格數量（Modal）/ 取消。原地更新 ephemeral 預覽。
async function handleMarketListingConfirm(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction) {
  const isButton = interaction.isButton?.();
  const isModal = interaction.isModalSubmit?.();
  if (!isButton && !isModal) return;
  const cid = interaction.customId;
  if (!cid?.startsWith("mktlist_")) return;

  try {
    // ── 改價格數量 Modal 送出 ──
    if (isModal && cid.startsWith(EDIT_MODAL_PREFIX)) {
      const parsed = parseOwnerToken(cid, EDIT_MODAL_PREFIX);
      if (!parsed) return;
      if (interaction.user.id !== parsed.ownerId) return notOwner(interaction);
      const pending = listingConfirm.getPending(parsed.token);
      if (!pending) return expired(interaction, true);
      if (pending.kind === "swap") return; // 物物交換的預覽卡沒有改價鈕

      const fields = {
        price: (interaction as ModalSubmitInteraction).fields.getTextInputValue("price"),
        qty: (interaction as ModalSubmitInteraction).fields.getTextInputValue("qty"),
        buyout: pending.kind === "auction" ? (interaction as ModalSubmitInteraction).fields.getTextInputValue("buyout") : undefined,
      };
      const res = listingConfirm.applyEdit(pending, fields);
      if (!res.ok) return interaction.reply({ content: res.note, flags: MessageFlags.Ephemeral });
      const { container } = await listingConfirm.buildPreview(client, pending);
      // 這個 modal 是從預覽卡開出來的，所以吃得到 update
      return (interaction as ModalSubmitInteraction & { update: ButtonInteraction["update"] }).update({
        components: [container],
        flags: V2,
      });
    }

    if (!isButton) return;

    // ── 確認上架 ──
    if (cid.startsWith(CONFIRM_PREFIX)) {
      const parsed = parseOwnerToken(cid, CONFIRM_PREFIX);
      if (!parsed) return;
      if (interaction.user.id !== parsed.ownerId) return notOwner(interaction);
      const pending = listingConfirm.getPending(parsed.token);
      if (!pending) return expired(interaction);

      await interaction.deferUpdate();
      const fin = await listingConfirm.finalize(client, pending);
      if (!fin.ok) {
        return interaction.editReply({
          components: [
            listingConfirm.simpleContainer(
              0xe74c3c,
              `# ❌ 上架未完成\n${fin.errorText}\n-# 這筆預覽已保留，修正後可重新用 \`/市集\` 上架。`,
            ),
          ],
          flags: V2,
        });
      }
      listingConfirm.drop(parsed.token);
      // 公開掛單卡統一發到市集頻道，交易動態集中一處；頻道抓不到才退回當前頻道。
      const listingChannelId = guildChannelId(interaction.guildId, "marketListing");
      let target = interaction.channel as SendableChannels | null;
      if (listingChannelId && listingChannelId !== interaction.channelId) {
        const routed = (await client.channels
          .fetch(listingChannelId)
          .catch(() => null)) as SendableChannels | null;
        if (routed?.send) target = routed;
      }
      const ackTail = target?.id ? `\n-# 掛單卡已發布於 <#${target.id}>` : "";
      await interaction.editReply({
        components: [listingConfirm.simpleContainer(0x2ecc71, `# ${fin.ackText}${ackTail}`)],
        flags: V2,
      });
      const publicMsg = { components: [fin.publicCard], flags: V2 as number };
      const sent = await (target?.send
        ? target.send(publicMsg)
        : interaction.followUp(publicMsg)
      ).catch((e) => {
        logger.error(`listing public card: ${e.message}`);
        return null;
      });
      // 有進度的單型記下訊息位置，之後成交/收滿/下架時就地更新這張公開卡
      if (fin.live && sent?.id) {
        await marketplaceService.setListingCardRef(client, {
          guildId: fin.guildId,
          listingId: fin.listingId,
          channelId: sent.channelId || target?.id,
          messageId: sent.id,
        }).catch(() => {});
      }
      return;
    }

    // ── 改價格數量（開 Modal）──
    if (cid.startsWith(EDIT_PREFIX)) {
      const parsed = parseOwnerToken(cid, EDIT_PREFIX);
      if (!parsed) return;
      if (interaction.user.id !== parsed.ownerId) return notOwner(interaction);
      const pending = listingConfirm.getPending(parsed.token);
      if (!pending) return expired(interaction);
      if (pending.kind === "swap") return; // 物物交換的預覽卡沒有改價鈕
      return (interaction as ButtonInteraction).showModal(listingConfirm.buildEditModal(pending)).catch((e) => {
        logger.error(`listing edit modal: ${e.message}`);
      });
    }

    // ── 取消 ──
    if (cid.startsWith(CANCEL_PREFIX)) {
      const parsed = parseOwnerToken(cid, CANCEL_PREFIX);
      if (!parsed) return;
      if (interaction.user.id !== parsed.ownerId) return notOwner(interaction);
      listingConfirm.drop(parsed.token);
      return interaction.update({
        components: [listingConfirm.simpleContainer(0x95a5a6, "# ↩️ 已取消\n未建立任何掛單，物品/金幣未被託管。")],
        flags: V2,
      });
    }
  } catch (error) {
    logger.error(`handleMarketListingConfirm:\n${error}\n${errStack(error)}`);
    if (interaction.isButton?.() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: "🔧 操作失敗，請稍後再試。", flags: MessageFlags.Ephemeral }).catch(() => {});
    } else {
      await interaction.followUp?.({ content: "🔧 操作失敗，請稍後再試。", flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["mktlist_"] as const;

export = Object.assign(handleMarketListingConfirm, { customIdPrefixes });
