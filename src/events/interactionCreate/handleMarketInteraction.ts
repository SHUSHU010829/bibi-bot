import { displayNameOf } from "../../utils/memberRoles";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  MessageFlags
} from "discord.js";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe, deferUpdateSafe } from "../../utils/safeAck";
import * as marketplaceService from "../../features/marketplace/marketplaceService";
import * as itemAccess from "../../features/marketplace/itemAccess";
import * as guildWarehouseListingService from "../../features/guildClub/warehouse/guildWarehouseListingService";
import {
  buildBrowseView,
  buildConfirmView,
  buildBidModal,
  buildBulkFulfillView,
  buildBulkQtyModal,
  buildBulkSellBuyView,
  buildBulkSellQtyModal,
  buildSwapFulfillView,
  buildSwapQtyModal,
  oreLabel,
  itemLabel,
  BUY_PREFIX,
  ACCEPT_PREFIX,
  FULFILL_PREFIX,
  BID_PREFIX,
  BULK_SELL_PREFIX,
  BULK_CONFIRM_PREFIX,
  BULK_CUSTOM_PREFIX,
  BULK_MODAL_PREFIX,
  BULKSELL_BUY_PREFIX,
  BULKSELL_CONFIRM_PREFIX,
  BULKSELL_CUSTOM_PREFIX,
  BULKSELL_MODAL_PREFIX,
  SWAP_SELL_PREFIX,
  SWAP_CONFIRM_PREFIX,
  SWAP_CUSTOM_PREFIX,
  SWAP_MODAL_PREFIX,
  CANCEL_PREFIX,
  CONFIRM_BUY,
  CONFIRM_ACCEPT,
  CONFIRM_FULFILL,
  CONFIRM_CANCEL,
  ABORT_ID,
  PAGE_PREV,
  PAGE_NEXT,
  REFRESH_ID,
  VIEW_BROWSE_ID,
  VIEW_MYSTALL_ID,
  VIEW_MYBIDS_ID,
  BID_MODAL_PREFIX,
  FILTER_TYPE_ID,
  FILTER_ITEM_ID
} from "../../features/marketplace/marketplaceView";
import { COIN_EMOJI } from "../../constants/coin";
import type { MarketItemType, MarketListingType } from "../../types/db";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, ModalSubmitInteraction, StringSelectMenuComponent, StringSelectMenuInteraction } from "discord.js";


import type { LooseResult } from "../../types/serviceResult";
import logger = require("../../utils/logger");
// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
const PAGE_SIZE = 5;

// 二次確認面板是 Components V2 訊息，不能被更新成「空 components」（Discord 會拒絕，
// 導致 update 直接 throw，成交／下架因此失敗）。改為更新成一段非空的狀態文字。
function statusPanel(text: string) {
  return new ContainerBuilder()
    .setAccentColor(0x95a5a6)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}

async function handleMarketInteraction(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  try {
    if (!client.marketListingsCollection) return;

    const cid = interaction.customId || "";
    const isMarket =
      cid.startsWith("market_");
    if (!isMarket) return;

    // ─── 篩選器（逛攤 type / item 下拉）─────────────────────────────────────
    if (interaction.isStringSelectMenu() && (cid === FILTER_TYPE_ID || cid === FILTER_ITEM_ID)) {
      const rl = consume(interaction.user.id, "market:browse", { windowMs: 1000, max: 3 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 切換太快，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      // 讀當前訊息的兩個 select 選中值（從舊 message 拿另一個 filter 的當前值）
      // 最簡單做法：從 interaction.message 的 components 解析，或直接給 default
      // 這裡用 interaction.message.components 解析目前另一個 filter 的選中值
      // 兩個 filter 的 option value 都是程式自己產的固定清單（見 buildBrowseView），
      // 所以可以收斂成 document 的聯集。
      let listingType: MarketListingType | "all" = "all";
      let itemType: MarketItemType | "all" = "all";
      try {
        const rows = interaction.message?.components || [];
        for (const row of rows) {
          // Components v2 的容器才有巢狀 components
          const inner = "components" in row ? row.components : [];
          for (const c of inner) {
            const comp = c as StringSelectMenuComponent;
            if (comp.customId === FILTER_TYPE_ID) {
              const sel = comp.options?.find((o) => o.default);
              listingType = (sel?.value as MarketListingType) || "all";
            }
            if (comp.customId === FILTER_ITEM_ID) {
              const sel = comp.options?.find((o) => o.default);
              itemType = (sel?.value as MarketItemType) || "all";
            }
          }
        }
      } catch { /* 解析失敗就用 all */ }

      // 把剛選的那個覆蓋
      if (cid === FILTER_TYPE_ID) listingType = ((interaction as StringSelectMenuInteraction).values[0] as MarketListingType) || "all";
      if (cid === FILTER_ITEM_ID) itemType = ((interaction as StringSelectMenuInteraction).values[0] as MarketItemType) || "all";

      if (!(await deferUpdateSafe(interaction))) return;
      const typeArg = listingType !== "all" ? listingType : null;
      const itemArg = itemType !== "all" ? itemType : null;
      const { listings, total } = await marketplaceService.listActive(client, interaction.guildId as string, {
        page: 0,
        pageSize: PAGE_SIZE,
        type: typeArg,
        itemType: itemArg,
      });
      const { container, rows: viewRows } = buildBrowseView(
        listings,
        total,
        0,
        PAGE_SIZE,
        { listingType, itemType },
        interaction.user.id
      );
      return interaction.editReply({
        components: [container, ...viewRows],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 翻頁（逛攤）────────────────────────────────────────────────────────
    if (interaction.isButton() && (cid.startsWith(PAGE_PREV) || cid.startsWith(PAGE_NEXT) || cid.startsWith(REFRESH_ID))) {
      // 限流：翻頁 / 重整
      const rl = consume(interaction.user.id, "market:browse", { windowMs: 1000, max: 2 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      // 解析 customId 格式：<prefix><page>:<listingType>:<itemType>
      const prefix = cid.startsWith(PAGE_PREV) ? PAGE_PREV : cid.startsWith(PAGE_NEXT) ? PAGE_NEXT : REFRESH_ID;
      const rest = cid.slice(prefix.length);
      const [pageStr, ltFilter, itFilter] = rest.split(":");
      const page = parseInt(pageStr, 10) || 0;
      // customId 裡的篩選值是這兩個選單自己寫進去的，必定是合法值
      const typeArg = ltFilter && ltFilter !== "all" ? (ltFilter as MarketListingType) : null;
      const itemArg = itFilter && itFilter !== "all" ? (itFilter as MarketItemType) : null;
      const listingType = (ltFilter as MarketListingType) || "all";
      const itemType = (itFilter as MarketItemType) || "all";

      if (!(await deferUpdateSafe(interaction))) return;
      const { listings, total } = await marketplaceService.listActive(client, interaction.guildId as string, {
        page,
        pageSize: PAGE_SIZE,
        type: typeArg,
        itemType: itemArg,
      });
      const { container, rows } = buildBrowseView(
        listings,
        total,
        page,
        PAGE_SIZE,
        { listingType, itemType },
        interaction.user.id
      );
      return interaction.editReply({
        components: [container, ...rows],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 點「購買」按鈕 → 顯示確認面板（ephemeral）──────────────────────────
    if (interaction.isButton() && cid.startsWith(BUY_PREFIX)) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const listingId = cid.slice(BUY_PREFIX.length);
      const listing = await client.marketListingsCollection.findOne({
        guild_id: interaction.guildId as string,
        listing_id: listingId,
        listing_type: { $in: ["sell", "guild_sell"] },
        status: "active",
      });
      if (!listing) {
        return interaction.editReply({ content: "❌ 此掛單已不存在或已售出。" });
      }
      if (listing.listing_type === "sell" && listing.seller_id === interaction.user.id) {
        return interaction.editReply({ content: "❌ 不能購買自己的掛單。" });
      }
      const { container, row } = buildConfirmView(listing, "buy");
      return interaction.editReply({ components: [container, row], flags: MessageFlags.IsComponentsV2 });
    }

    // ─── 點「接受換礦」→ 確認面板（ephemeral）──────────────────────────────
    if (interaction.isButton() && cid.startsWith(ACCEPT_PREFIX)) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const listingId = cid.slice(ACCEPT_PREFIX.length);
      const listing = await client.marketListingsCollection.findOne({
        guild_id: interaction.guildId as string,
        listing_id: listingId,
        listing_type: "barter",
        status: "active",
      });
      if (!listing) {
        return interaction.editReply({ content: "❌ 此掛單已不存在或已成交。" });
      }
      if (listing.seller_id === interaction.user.id) {
        return interaction.editReply({ content: "❌ 不能接受自己的換礦單。" });
      }
      const { container, row } = buildConfirmView(listing, "accept");
      return interaction.editReply({ components: [container, row], flags: MessageFlags.IsComponentsV2 });
    }

    // ─── 點「賣給他」（fulfill want）→ 確認面板（ephemeral）────────────────
    if (interaction.isButton() && cid.startsWith(FULFILL_PREFIX)) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const listingId = cid.slice(FULFILL_PREFIX.length);
      const listing = await client.marketListingsCollection.findOne({
        guild_id: interaction.guildId as string,
        listing_id: listingId,
        listing_type: "want",
        status: "active",
      });
      if (!listing) {
        return interaction.editReply({ content: "❌ 此徵求單已不存在或已成交。" });
      }
      if (listing.seller_id === interaction.user.id) {
        return interaction.editReply({ content: "❌ 不能回應自己的徵求單。" });
      }
      const { container, row } = buildConfirmView(listing, "fulfill");
      return interaction.editReply({ components: [container, row], flags: MessageFlags.IsComponentsV2 });
    }

    // ─── 點「賣給他」（bulk）→ 賣出預覽面板（ephemeral）──────────────────────
    if (interaction.isButton() && cid.startsWith(BULK_SELL_PREFIX)) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const listingId = cid.slice(BULK_SELL_PREFIX.length);
      const preview = await marketplaceService.getBulkPreview(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
      });
      if (!preview.ok) {
        const msgs = {
          not_found: "❌ 此收購單已不存在或已收滿。",
          own_listing: "❌ 不能賣給自己的收購單。",
        };
        return interaction.editReply({ content: msgs[preview.reason as keyof typeof msgs] || "🔧 讀取收購單失敗，請稍後再試。" });
      }
      if (preview.remaining <= 0) {
        return interaction.editReply({ content: "✅ 這張收購單已經收滿了。" });
      }
      if (preview.sellable <= 0) {
        const name = itemAccess.itemLabel(preview.item.item_type, preview.item.item_key);
        return interaction.editReply({
          components: [statusPanel(`📦 你目前沒有可賣的 ${name}（持有 ${preview.have}）。\n-# 去採集一些再回來賣吧！`)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      const { container, row } = buildBulkFulfillView(preview);
      return interaction.editReply({ components: [container, row], flags: MessageFlags.IsComponentsV2 });
    }

    // ─── 點「自訂數量」（bulk）→ 彈出 modal ─────────────────────────────────
    if (interaction.isButton() && cid.startsWith(BULK_CUSTOM_PREFIX)) {
      const listingId = cid.slice(BULK_CUSTOM_PREFIX.length);
      const preview = await marketplaceService.getBulkPreview(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
      });
      if (!preview.ok || preview.sellable <= 0) {
        return interaction.reply({ content: "❌ 此收購單已不可賣（已收滿或你沒有庫存）。", flags: MessageFlags.Ephemeral });
      }
      return (interaction as ButtonInteraction).showModal(buildBulkQtyModal(listingId, preview.sellable));
    }

    // ─── 確認賣出（bulk：一鍵賣出可賣上限）────────────────────────────────────
    if (interaction.isButton() && cid.startsWith(BULK_CONFIRM_PREFIX)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      await interaction.update({
        components: [statusPanel("⏳ 處理中…")],
        flags: MessageFlags.IsComponentsV2,
      });
      const listingId = cid.slice(BULK_CONFIRM_PREFIX.length);
      const result = await marketplaceService.fulfillBulk(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
        sellerName: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
      });
      if (result.ok) notifyBulkBuyer(client, result);
      return interaction.editReply({
        components: [statusPanel(formatBulkResult(result))],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 點「購買」（bulk_sell）→ 買入預覽面板（ephemeral）─────────────────────
    if (interaction.isButton() && cid.startsWith(BULKSELL_BUY_PREFIX)) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const listingId = cid.slice(BULKSELL_BUY_PREFIX.length);
      const preview = await marketplaceService.getBulkSellPreview(client, {
        listingId,
        buyerId: interaction.user.id,
        guildId: interaction.guildId as string,
      });
      if (!preview.ok) {
        const msgs = {
          not_found: "❌ 此賣單已不存在或已售完。",
          own_listing: "❌ 不能購買自己的賣單。",
        };
        return interaction.editReply({ content: msgs[preview.reason as keyof typeof msgs] || "🔧 讀取賣單失敗，請稍後再試。" });
      }
      if (preview.remaining <= 0) {
        return interaction.editReply({ content: "✅ 這張賣單已經售完了。" });
      }
      if (preview.buyable <= 0) {
        return interaction.editReply({
          components: [statusPanel(`💰 你的餘額不足以購買（單價 ${preview.unit.toLocaleString()}，餘額 ${preview.balance.toLocaleString()}）。\n-# 先去賺點金幣再回來買吧！`)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      const { container, row } = buildBulkSellBuyView(preview);
      return interaction.editReply({ components: [container, row], flags: MessageFlags.IsComponentsV2 });
    }

    // ─── 點「自訂數量」（bulk_sell）→ 彈出 modal ────────────────────────────────
    if (interaction.isButton() && cid.startsWith(BULKSELL_CUSTOM_PREFIX)) {
      const listingId = cid.slice(BULKSELL_CUSTOM_PREFIX.length);
      const preview = await marketplaceService.getBulkSellPreview(client, {
        listingId,
        buyerId: interaction.user.id,
        guildId: interaction.guildId as string,
      });
      if (!preview.ok || preview.buyable <= 0) {
        return interaction.reply({ content: "❌ 此賣單已不可買（已售完或你餘額不足）。", flags: MessageFlags.Ephemeral });
      }
      return (interaction as ButtonInteraction).showModal(buildBulkSellQtyModal(listingId, preview.buyable));
    }

    // ─── 確認買入（bulk_sell：一鍵買入可買上限）───────────────────────────────
    if (interaction.isButton() && cid.startsWith(BULKSELL_CONFIRM_PREFIX)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      await interaction.update({
        components: [statusPanel("⏳ 處理中…")],
        flags: MessageFlags.IsComponentsV2,
      });
      const listingId = cid.slice(BULKSELL_CONFIRM_PREFIX.length);
      const result = await marketplaceService.fulfillBulkSell(client, {
        listingId,
        buyerId: interaction.user.id,
        guildId: interaction.guildId as string,
        buyerName: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
      });
      if (result.ok) notifyBulkSellSeller(client, result);
      return interaction.editReply({
        components: [statusPanel(formatBulkSellResult(result))],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 點「賣給他」（swap）→ 交出預覽面板（ephemeral）───────────────────────
    if (interaction.isButton() && cid.startsWith(SWAP_SELL_PREFIX)) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const listingId = cid.slice(SWAP_SELL_PREFIX.length);
      const preview = await marketplaceService.getSwapPreview(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
      });
      if (!preview.ok) {
        const msgs = {
          not_found: "❌ 此物物交換單已不存在或已換滿。",
          own_listing: "❌ 不能跟自己的交換單成交。",
        };
        return interaction.editReply({ content: msgs[preview.reason as keyof typeof msgs] || "🔧 讀取交換單失敗，請稍後再試。" });
      }
      if (preview.remainingWant <= 0) {
        return interaction.editReply({ content: "✅ 這張交換單已經換滿了。" });
      }
      if (preview.sellable <= 0) {
        const name = itemAccess.itemLabel(preview.want.type, preview.want.key);
        return interaction.editReply({
          components: [statusPanel(`📦 你目前沒有可交出的 ${name}（持有 ${preview.haveWant}）。\n-# 去取得一些再回來換吧！`)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      const { container, row } = buildSwapFulfillView(preview);
      return interaction.editReply({ components: [container, row], flags: MessageFlags.IsComponentsV2 });
    }

    // ─── 點「自訂數量」（swap）→ 彈出 modal ────────────────────────────────────
    if (interaction.isButton() && cid.startsWith(SWAP_CUSTOM_PREFIX)) {
      const listingId = cid.slice(SWAP_CUSTOM_PREFIX.length);
      const preview = await marketplaceService.getSwapPreview(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
      });
      if (!preview.ok || preview.sellable <= 0) {
        return interaction.reply({ content: "❌ 此交換單已不可換（已換滿或你沒有庫存）。", flags: MessageFlags.Ephemeral });
      }
      return (interaction as ButtonInteraction).showModal(buildSwapQtyModal(listingId, preview.sellable));
    }

    // ─── 確認交出（swap：一鍵交出可交上限）────────────────────────────────────
    if (interaction.isButton() && cid.startsWith(SWAP_CONFIRM_PREFIX)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      await interaction.update({
        components: [statusPanel("⏳ 處理中…")],
        flags: MessageFlags.IsComponentsV2,
      });
      const listingId = cid.slice(SWAP_CONFIRM_PREFIX.length);
      const result = await marketplaceService.fulfillSwap(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
        sellerName: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
      });
      if (result.ok) notifySwapCreator(client, result);
      return interaction.editReply({
        components: [statusPanel(formatSwapResult(result))],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 點「出價」（auction bid）→ 彈出 modal ──────────────────────────────
    if (interaction.isButton() && cid.startsWith(BID_PREFIX)) {
      const listingId = cid.slice(BID_PREFIX.length);
      const listing = await client.marketListingsCollection.findOne({
        guild_id: interaction.guildId as string,
        listing_id: listingId,
        listing_type: "auction",
        status: "active",
      });
      if (!listing) {
        return interaction.reply({ content: "❌ 此競標已不存在或已結標。", flags: MessageFlags.Ephemeral });
      }
      if (listing.seller_id === interaction.user.id) {
        return interaction.reply({ content: "❌ 不能對自己的競標品出價。", flags: MessageFlags.Ephemeral });
      }
      return (interaction as ButtonInteraction).showModal(buildBidModal(listingId, listing));
    }

    // ─── 點「下架」→ 確認面板（ephemeral）──────────────────────────────────
    if (interaction.isButton() && cid.startsWith(CANCEL_PREFIX)) {
      // customId 格式：market_cancel_<sellerId>_<listingId>
      // 舊格式（無 sellerId）也兼容：market_cancel_<listingId>
      const rest = cid.slice(CANCEL_PREFIX.length);
      const parts = rest.split("_");
      let ownerIdFromCid: string | null = null;
      let listingId = rest;
      if (parts.length >= 2) {
        ownerIdFromCid = parts[0];
        listingId = parts.slice(1).join("_");
      }
      if (ownerIdFromCid && ownerIdFromCid !== interaction.user.id) {
        return interaction.reply({
          content: "❌ 這不是你的攤位，沒辦法下架。",
          flags: MessageFlags.Ephemeral,
        });
      }
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const listing = await client.marketListingsCollection.findOne({
        guild_id: interaction.guildId as string,
        listing_id: listingId,
        status: "active",
      });
      if (!listing) {
        return interaction.editReply({ content: "❌ 此掛單已不存在。" });
      }
      if (listing.seller_id !== interaction.user.id) {
        return interaction.editReply({ content: "❌ 你沒有權限下架此掛單。" });
      }
      const { container, row } = buildConfirmView(listing, "cancel");
      return interaction.editReply({ components: [container, row], flags: MessageFlags.IsComponentsV2 });
    }

    // ─── 取消按鈕（中止二次確認）─────────────────────────────────────────────
    if (interaction.isButton() && cid === ABORT_ID) {
      return interaction.update({
        components: [statusPanel("✖️ 已取消操作。")],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 確認購買（confirm buy）────────────────────────────────────────────
    if (interaction.isButton() && cid.startsWith(CONFIRM_BUY)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      // 鎖面板防重複（V2 訊息不可清空 components，改更新為處理中狀態）
      await interaction.update({
        components: [statusPanel("⏳ 處理中…")],
        flags: MessageFlags.IsComponentsV2,
      });
      const listingId = cid.slice(CONFIRM_BUY.length);
      // 先看是 sell 還是 guild_sell，分派到不同 service
      const peek = await client.marketListingsCollection.findOne(
        { guild_id: interaction.guildId as string, listing_id: listingId },
        { projection: { listing_type: 1 } }
      );
      const isGuildSell = peek?.listing_type === "guild_sell";
      const result = isGuildSell
        ? await guildWarehouseListingService.purchase(client, {
            listingId,
            buyerId: interaction.user.id,
            guildId: interaction.guildId as string,
            buyerName: displayNameOf(interaction.member, interaction.user.username),
            member: interaction.member,
          })
        : await marketplaceService.buyNow(client, {
            listingId,
            buyerId: interaction.user.id,
            guildId: interaction.guildId as string,
            buyerName: displayNameOf(interaction.member, interaction.user.username),
            member: interaction.member,
          });
      // `!isGuildSell` 窄化不了 result（兩支 service 的回傳形狀不同），改判 fee：
      // 只有 marketplaceService.buyNow 的成功支有這個欄位。
      if (result.ok && !isGuildSell && "fee" in result) {
        const l = result.listing;
        marketplaceService.dmUser(
          client,
          l.seller_id,
          `💰 你的賣礦掛單 **#${l.listing_id}** ${itemLabel(l)} ×${l.qty} 已售出！\n` +
            `售價 **${(l.price as number).toLocaleString()}** 🪙（手續費 ${result.fee || 0}），金幣已入帳。`
        );
      }
      return interaction.editReply({
        // 兩支 service 的回傳形狀不同，isGuildSell 窄化不了 result
        components: [
          statusPanel(
            isGuildSell
              ? formatGuildSellBuyResult(result as GuildSellBuyResult)
              : formatBuyResult(result as BuyResult),
          ),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 確認換礦（confirm accept）────────────────────────────────────────
    if (interaction.isButton() && cid.startsWith(CONFIRM_ACCEPT)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      await interaction.update({
        components: [statusPanel("⏳ 處理中…")],
        flags: MessageFlags.IsComponentsV2,
      });
      const listingId = cid.slice(CONFIRM_ACCEPT.length);
      const result = await marketplaceService.acceptBarter(client, {
        listingId,
        acceptorId: interaction.user.id,
        guildId: interaction.guildId as string,
        acceptorName: displayNameOf(interaction.member, interaction.user.username),
      });
      if (result.ok) {
        const l = result.listing;
        marketplaceService.dmUser(
          client,
          l.seller_id,
          `🔄 你的換礦單 **#${l.listing_id}** 已成交！\n` +
            `你付出 ${oreLabel(l.ore)} ×${l.qty}，得到 ${oreLabel(l.want_ore)} ×${l.want_qty}。`
        );
      }
      return interaction.editReply({
        components: [statusPanel(formatBarterResult(result))],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 確認賣給他（confirm fulfill）─────────────────────────────────────
    if (interaction.isButton() && cid.startsWith(CONFIRM_FULFILL)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      await interaction.update({
        components: [statusPanel("⏳ 處理中…")],
        flags: MessageFlags.IsComponentsV2,
      });
      const listingId = cid.slice(CONFIRM_FULFILL.length);
      const result = await marketplaceService.fulfillWant(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
        sellerName: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
      });
      if (result.ok) {
        const l = result.listing;
        const wantItem = marketplaceService.resolveListingItem(l);
        const payItem = marketplaceService.resolveListingPayItem(l);
        const paidStr = payItem
          ? itemAccess.itemLabel(payItem.item_type, payItem.item_key, payItem.qty)
          : `**${(l.pay_coin || 0).toLocaleString()}** 🪙`;
        marketplaceService.dmUser(
          client,
          l.seller_id,
          `📋 你的徵求單 **#${l.listing_id}** 已被滿足！\n` +
            `你收到 ${itemAccess.itemLabel(wantItem.item_type, wantItem.item_key, l.qty)}，付出 ${paidStr}。`
        );
      }
      return interaction.editReply({
        components: [statusPanel(formatFulfillResult(result))],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 確認下架（confirm cancel）────────────────────────────────────────
    if (interaction.isButton() && cid.startsWith(CONFIRM_CANCEL)) {
      const rl = consume(interaction.user.id, "market:cancel", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      await interaction.update({
        components: [statusPanel("⏳ 處理中…")],
        flags: MessageFlags.IsComponentsV2,
      });
      const listingId = cid.slice(CONFIRM_CANCEL.length);
      const result = await marketplaceService.cancelListing(client, {
        listingId,
        guildId: interaction.guildId as string,
        userId: interaction.user.id,
      });
      if (!result.ok) {
        const msgs = {
          not_found: "❌ 找不到此掛單（可能已成交）。",
          not_owner: "❌ 你沒有權限下架此掛單。",
          race: "⚡ 操作衝突，請重試。",
        };
        return interaction.editReply({
          components: [statusPanel(msgs[result.reason as keyof typeof msgs] || "🔧 下架失敗，請稍後再試。")],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      const cancelledBack = result.listing.listing_type === "guild_sell"
        ? "物資已退回公會倉庫"
        : "託管的礦石／金幣已退回你的帳戶";
      return interaction.editReply({
        components: [statusPanel(`✅ **#${result.listing.listing_id}** 已下架，${cancelledBack}。`)],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ─── 競標 modal submit────────────────────────────────────────────────────
    if (interaction.isModalSubmit() && cid.startsWith(BID_MODAL_PREFIX)) {
      const listingId = cid.slice(BID_MODAL_PREFIX.length);
      const rawAmount = (interaction as ModalSubmitInteraction).fields.getTextInputValue("bid_amount");
      const amount = parseInt(rawAmount.replace(/[,，\s]/g, ""), 10);
      if (!Number.isFinite(amount) || amount <= 0) {
        return interaction.reply({ content: "❌ 請輸入有效的出價金額（正整數）。", flags: MessageFlags.Ephemeral });
      }
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const result = await marketplaceService.placeBid(client, {
        listingId,
        bidderId: interaction.user.id,
        guildId: interaction.guildId as string,
        bidderName: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
        amount,
      });
      const { components } = buildBidResultView(result, amount);
      return interaction.editReply({
        components,
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    // ─── 收購 自訂數量 modal submit ───────────────────────────────────────
    if (interaction.isModalSubmit() && cid.startsWith(BULK_MODAL_PREFIX)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      const listingId = cid.slice(BULK_MODAL_PREFIX.length);
      const raw = (interaction as ModalSubmitInteraction).fields.getTextInputValue("bulk_qty");
      const qty = parseInt(String(raw).replace(/[,，\s]/g, ""), 10);
      if (!Number.isFinite(qty) || qty <= 0) {
        return interaction.reply({ content: "❌ 請輸入有效的數量（正整數）。", flags: MessageFlags.Ephemeral });
      }
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const result = await marketplaceService.fulfillBulk(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
        sellerName: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
        qty,
      });
      if (result.ok) notifyBulkBuyer(client, result);
      return interaction.editReply({
        components: [statusPanel(formatBulkResult(result))],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    // ─── 賣單 自訂數量 modal submit ───────────────────────────────────────
    if (interaction.isModalSubmit() && cid.startsWith(BULKSELL_MODAL_PREFIX)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      const listingId = cid.slice(BULKSELL_MODAL_PREFIX.length);
      const raw = (interaction as ModalSubmitInteraction).fields.getTextInputValue("bulk_qty");
      const qty = parseInt(String(raw).replace(/[,，\s]/g, ""), 10);
      if (!Number.isFinite(qty) || qty <= 0) {
        return interaction.reply({ content: "❌ 請輸入有效的數量（正整數）。", flags: MessageFlags.Ephemeral });
      }
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const result = await marketplaceService.fulfillBulkSell(client, {
        listingId,
        buyerId: interaction.user.id,
        guildId: interaction.guildId as string,
        buyerName: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
        qty,
      });
      if (result.ok) notifyBulkSellSeller(client, result);
      return interaction.editReply({
        components: [statusPanel(formatBulkSellResult(result))],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    // ─── 物物交換 自訂數量 modal submit ───────────────────────────────────────
    if (interaction.isModalSubmit() && cid.startsWith(SWAP_MODAL_PREFIX)) {
      const rl = consume(interaction.user.id, "market:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        return interaction.reply({
          content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      const listingId = cid.slice(SWAP_MODAL_PREFIX.length);
      const raw = (interaction as ModalSubmitInteraction).fields.getTextInputValue("bulk_qty");
      const qty = parseInt(String(raw).replace(/[,，\s]/g, ""), 10);
      if (!Number.isFinite(qty) || qty <= 0) {
        return interaction.reply({ content: "❌ 請輸入有效的數量（正整數）。", flags: MessageFlags.Ephemeral });
      }
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const result = await marketplaceService.fulfillSwap(client, {
        listingId,
        sellerId: interaction.user.id,
        guildId: interaction.guildId as string,
        sellerName: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
        qty,
      });
      if (result.ok) notifySwapCreator(client, result);
      return interaction.editReply({
        components: [statusPanel(formatSwapResult(result))],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    // ─── 快捷後續：回到 /市集 逛攤 ────────────────────────────────────────────
    if (interaction.isButton() && cid === VIEW_BROWSE_ID) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const { listings, total } = await marketplaceService.listActive(client, interaction.guildId as string, {
        page: 0,
        pageSize: PAGE_SIZE,
      });
      const { container, rows } = buildBrowseView(
        listings,
        total,
        0,
        PAGE_SIZE,
        {},
        interaction.user.id
      );
      return interaction.editReply({
        components: [container, ...rows],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    // ─── 快捷後續：回到 /市集 我的攤位 ─────────────────────────────────────────
    if (interaction.isButton() && cid === VIEW_MYSTALL_ID) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const { buildMyStallView } = require("../../features/marketplace/marketplaceView");
      const listings = await marketplaceService.listByOwner(
        client,
        interaction.guildId as string,
        interaction.user.id
      );
      const { container, rows } = buildMyStallView(listings);
      return interaction.editReply({
        components: [container, ...rows],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    // ─── 快捷後續：查看我目前領先的競標 ───────────────────────────────────────
    if (interaction.isButton() && cid === VIEW_MYBIDS_ID) {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const { buildMyBidsView } = require("../../features/marketplace/marketplaceView");
      const listings = await marketplaceService.listByBidder(
        client,
        interaction.guildId as string,
        interaction.user.id
      );
      const { container, rows } = buildMyBidsView(listings);
      return interaction.editReply({
        components: [container, ...rows],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

  } catch (error) {
    logger.error(`handleMarketInteraction:\n${error}\n${errStack(error)}`);
    try {
      const errMsg = {
        content: "🔧 操作失敗，請稍後再試。",
        flags: MessageFlags.Ephemeral as const,
      };
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(errMsg);
      } else {
        await interaction.reply(errMsg);
      }
    } catch (_) { /* noop */ }
  }
};

// ─── 回應格式化 ──────────────────────────────────────────────────────────────
// 這些格式化函式的參數型別一律從 service 的回傳推，不要手抄一份。
type BuyResult = Awaited<ReturnType<typeof marketplaceService.buyNow>>;
type GuildSellBuyResult = Awaited<ReturnType<typeof guildWarehouseListingService.purchase>>;
type BarterResult = Awaited<ReturnType<typeof marketplaceService.acceptBarter>>;
type FulfillResult = Awaited<ReturnType<typeof marketplaceService.fulfillWant>>;
type BulkResult = Awaited<ReturnType<typeof marketplaceService.fulfillBulk>>;
type BulkSellResult = Awaited<ReturnType<typeof marketplaceService.fulfillBulkSell>>;
type SwapResult = Awaited<ReturnType<typeof marketplaceService.fulfillSwap>>;
type BidResult = Awaited<ReturnType<typeof marketplaceService.placeBid>>;
function formatBuyResult(result: LooseResult<BuyResult>) {
  if (!result.ok) {
    const msgs = {
      not_found: "❌ 此掛單已不存在或已售出。",
      own_listing: "❌ 不能購買自己的掛單。",
      backpack_full: `🎒 你的背包已滿（${result.used}/${result.cap}），無法收下礦石！`,
      insufficient_coins: `💰 餘額不足！你目前 **${(result.balance || 0).toLocaleString()}** ${COIN_EMOJI}。`,
      grant_failed: "🔧 扣款失敗，請稍後再試。",
      race: "⚡ 剛好有人同時購買，請重試。",
    };
    return msgs[result.reason as keyof typeof msgs] || "🔧 購買失敗，請稍後再試。";
  }
  const l = result.listing;
  const item = marketplaceService.resolveListingItem(l);
  const deliveredLine =
    item.item_type === "fish" ? "魚已放進你的魚袋 🎣"
    : item.item_type === "veggie" ? "農產品已放進你的菜籃 🌾"
    : "礦石已放進你的背包 🎒";
  return (
    `✅ **購買成功！**\n` +
    `**#${l.listing_id}** ${itemLabel(l)} ×${l.qty}\n` +
    // 買斷成功的掛單必定有價格（want / bulk 這類沒價格的走不到這裡）
    `花費 **${(l.price as number).toLocaleString()}** ${COIN_EMOJI}（手續費 ${result.fee || 0}）\n` +
    `${deliveredLine}`
  );
}

function formatGuildSellBuyResult(result: LooseResult<GuildSellBuyResult>) {
  if (!result.ok) {
    const msgs = {
      not_found: "❌ 此公會寄售已不存在或已售出。",
      unknown_kind: "❌ 物品類別異常，請通知管理員。",
      backpack_full: `🎒 你的背包已滿（${result.used}/${result.cap}），無法收下這批物資！`,
      insufficient_coins: `💰 餘額不足！你目前 **${(result.balance || 0).toLocaleString()}** ${COIN_EMOJI}（需要 ${(result.need || 0).toLocaleString()}）。`,
      grant_failed: "🔧 扣款失敗，請稍後再試。",
      race: "⚡ 剛好有人同時購買，請重試。",
    };
    return msgs[result.reason as keyof typeof msgs] || "🔧 購買失敗，請稍後再試。";
  }
  const l = result.listing;
  const kind = l.item_kind;
  const where =
    kind === "fish_bag" ? "魚袋 🎣" : kind === "veggie_bag" ? "菜籃 🌾" : "背包 🎒";
  return (
    `✅ **購買成功！**\n` +
    `**#${l.listing_id}** ${itemLabel(l)} ×${l.qty}（來自 🏰 ${l.guild_club_name || "公會"}）\n` +
    `花費 **${l.price.toLocaleString()}** ${COIN_EMOJI}\n` +
    `物資已放進你的${where}`
  );
}

function formatBarterResult(result: LooseResult<BarterResult>) {
  if (!result.ok) {
    const msgs = {
      not_found: "❌ 此換礦單已不存在或已成交。",
      own_listing: "❌ 不能接受自己的換礦單。",
      insufficient: `🎒 你沒有足夠的 ${result.oreDef?.name || "礦石"}（持有 ${result.have}）。`,
      acceptor_full: `🎒 你的背包已滿（${result.used}/${result.cap}），無法收下礦石！`,
      seller_full: "🎒 掛單者的背包已滿，無法接受此交換！",
      race: "⚡ 剛好有人同時接受，請重試。",
    };
    return msgs[result.reason as keyof typeof msgs] || "🔧 換礦失敗，請稍後再試。";
  }
  const l = result.listing;
  return (
    `✅ **換礦成功！**\n` +
    `**#${l.listing_id}**\n` +
    `你付出 ${oreLabel(l.want_ore)} ×${l.want_qty}，得到 ${oreLabel(l.ore)} ×${l.qty} 🎒`
  );
}

function formatFulfillResult(result: LooseResult<FulfillResult>) {
  if (!result.ok) {
    const msgs = {
      not_found: "❌ 此徵求單已不存在或已成交。",
      own_listing: "❌ 不能回應自己的徵求單。",
      insufficient: `📦 你沒有足夠的 ${result.wantDef?.name || "物品"}（持有 ${result.have}）。`,
      buyer_full: "🎒 徵求者的背包已滿，無法接受此交易！",
      seller_full: `🎒 你的背包已滿，無法收下付款！`,
      race: "⚡ 剛好有人同時成交，請重試。",
    };
    return msgs[result.reason as keyof typeof msgs] || "🔧 賣出失敗，請稍後再試。";
  }
  const l = result.listing;
  const wantItem = result.wantItem || marketplaceService.resolveListingItem(l);
  const payItem = result.payItem || marketplaceService.resolveListingPayItem(l);
  const receiveStr = payItem
    ? itemAccess.itemLabel(payItem.item_type, payItem.item_key, payItem.qty)
    : `**${result.proceeds.toLocaleString()}** ${COIN_EMOJI}（扣除 ${result.fee} 手續費）`;
  return (
    `✅ **賣出成功！**\n` +
    `**#${l.listing_id}**\n` +
    `你賣出 ${itemAccess.itemLabel(wantItem.item_type, wantItem.item_key, l.qty)}，收到 ${receiveStr} 🎒`
  );
}

function formatBulkResult(result: LooseResult<BulkResult>) {
  if (!result.ok) {
    const msgs = {
      not_found: "❌ 此收購單已不存在或已收滿。",
      filled: "✅ 這張收購單剛好已被收滿了，你的庫存原封不動。",
      own_listing: "❌ 不能賣給自己的收購單。",
      insufficient: `📦 你沒有可賣的庫存（持有 ${result.have || 0}）。`,
      race: "⚡ 剛好有人同時賣入，請重試。",
      disabled: "🔧 收購暫時無法使用。",
    };
    return msgs[result.reason] || "🔧 賣出失敗，請稍後再試。";
  }
  const item = result.item;
  const itemName = itemAccess.itemLabel(item.item_type, item.item_key, result.sold);
  const bagPhrase =
    item.item_type === "fish" ? "🎣" : item.item_type === "veggie" ? "🌾" : "🎒";
  const mailedLine = result.mailed > 0
    ? `\n-# 對方背包滿了，其中 ${result.mailed} 個已暫存到他的信箱。`
    : "";
  const progressLine = result.completed
    ? `\n🎉 此收購單已收滿並結束！`
    : `\n目前進度 **${result.newFilled.toLocaleString()} / ${(result.newFilled + result.remaining).toLocaleString()}**（尚缺 ${result.remaining.toLocaleString()}）`;
  return (
    `✅ **賣出成功！** ${bagPhrase}\n` +
    `**#${result.listing.listing_id}** 你賣出 ${itemName}\n` +
    `收到 **${result.proceeds.toLocaleString()}** ${COIN_EMOJI}（每個 ${result.unitPrice.toLocaleString()}）` +
    progressLine +
    mailedLine
  );
}

// 通知收購單發起者：有人賣入 / 已收滿 / 溢出進信箱
function notifyBulkBuyer(client: Client, result: Extract<BulkResult, { ok: true }>) {
  const l = result.listing;
  const itemName = itemAccess.itemLabel(result.item.item_type, result.item.item_key, result.sold);
  let msg =
    `🛒 你的收購單 **#${l.listing_id}** 有人賣入 ${itemName}！\n` +
    (result.completed
      ? `🎉 已收滿 **${l.qty.toLocaleString()} / ${l.qty.toLocaleString()}**，收購結束。`
      : `目前進度 **${result.newFilled.toLocaleString()} / ${l.qty.toLocaleString()}**（尚缺 ${result.remaining.toLocaleString()}）`);
  if (result.mailed > 0) {
    msg += `\n📬 背包放不下，其中 ${result.mailed} 個已暫存到你的信箱，請用 \`/信箱 物品\` 領取。`;
  }
  marketplaceService.dmUser(client, l.seller_id, msg);
}

function formatBulkSellResult(result: LooseResult<BulkSellResult>) {
  if (!result.ok) {
    const msgs = {
      not_found: "❌ 此賣單已不存在或已售完。",
      filled: "✅ 這張賣單剛好已被買完了，你的金幣原封不動。",
      own_listing: "❌ 不能購買自己的賣單。",
      insufficient_coins: `💰 你的餘額不足以買入（餘額 ${(result.balance || 0).toLocaleString()} ${COIN_EMOJI}）。`,
      race: "⚡ 剛好有人同時買入，請重試。",
      disabled: "🔧 賣單暫時無法使用。",
    };
    return msgs[result.reason] || "🔧 買入失敗，請稍後再試。";
  }
  const item = result.item;
  const itemName = itemAccess.itemLabel(item.item_type, item.item_key, result.bought);
  const bagPhrase =
    item.item_type === "fish" ? "🎣" : item.item_type === "veggie" ? "🌾" : "🎒";
  const mailedLine = result.mailed > 0
    ? `\n-# 背包滿了，其中 ${result.mailed} 個已暫存到你的信箱，請用 \`/信箱 物品\` 領取。`
    : "";
  const progressLine = result.completed
    ? `\n🎉 此賣單已售完並結束！`
    : `\n目前進度 **${result.newFilled.toLocaleString()} / ${(result.newFilled + result.remaining).toLocaleString()}**（尚餘 ${result.remaining.toLocaleString()}）`;
  return (
    `✅ **買入成功！** ${bagPhrase}\n` +
    `**#${result.listing.listing_id}** 你買入 ${itemName}\n` +
    `付出 **${result.cost.toLocaleString()}** ${COIN_EMOJI}（每個 ${result.unitPrice.toLocaleString()}）` +
    progressLine +
    mailedLine
  );
}

// 通知賣單發起者：有人買入 / 已售完，並回報實收（已扣手續費）
function notifyBulkSellSeller(
  client: Client,
  result: Extract<BulkSellResult, { ok: true }>,
) {
  const l = result.listing;
  const itemName = itemAccess.itemLabel(result.item.item_type, result.item.item_key, result.bought);
  let msg =
    `📦 你的賣單單 **#${l.listing_id}** 有人買走 ${itemName}！\n` +
    `實收 **${result.proceeds.toLocaleString()}** ${COIN_EMOJI}（已扣 ${result.fee.toLocaleString()} 手續費）\n` +
    (result.completed
      ? `🎉 已全數售出 **${l.qty.toLocaleString()} / ${l.qty.toLocaleString()}**，賣單結束。`
      : `目前進度 **${result.newFilled.toLocaleString()} / ${l.qty.toLocaleString()}**（尚餘 ${result.remaining.toLocaleString()}）`);
  marketplaceService.dmUser(client, l.seller_id, msg);
}

function formatSwapResult(result: LooseResult<SwapResult>) {
  if (!result.ok) {
    const msgs = {
      not_found: "❌ 此物物交換單已不存在或已換滿。",
      filled: "✅ 這張交換單剛好已換滿了，你的庫存原封不動。",
      own_listing: "❌ 不能跟自己的交換單成交。",
      insufficient: `📦 你沒有可交出的庫存（持有 ${result.have || 0}）。`,
      insufficient_fee: `💰 手續費不足！需要 **${(result.need || 0).toLocaleString()}** ${COIN_EMOJI}，你目前 **${(result.balance || 0).toLocaleString()}** ${COIN_EMOJI}。`,
      race: "⚡ 剛好有人同時成交，請重試。",
      disabled: "🔧 物物交換暫時無法使用。",
    };
    return msgs[result.reason] || "🔧 交換失敗，請稍後再試。";
  }
  const wantName = itemAccess.itemLabel(result.want.type, result.want.key, result.sold);
  const giveName = itemAccess.itemLabel(result.give.type, result.give.key, result.giveOut);
  const feeLine = result.fee > 0 ? `（手續費 ${result.fee.toLocaleString()} ${COIN_EMOJI}）` : "";
  const mailedBits: string[] = [];
  if (result.giveMailed > 0) mailedBits.push(`你有 ${result.giveMailed} 個放不下已進信箱`);
  const mailedLine = mailedBits.length ? `\n-# ${mailedBits.join("、")}，請用 \`/信箱 物品\` 領取。` : "";
  const progressLine = result.completed
    ? `\n🎉 此交換單已換滿並結束！`
    : `\n目前進度 **${result.newFilled.toLocaleString()} / ${(result.newFilled + result.remaining).toLocaleString()}**（尚缺 ${result.remaining.toLocaleString()}）`;
  return (
    `✅ **交換成功！** 🔄\n` +
    `**#${result.listing.listing_id}** 你交出 ${wantName}，領到 ${giveName} ${feeLine}` +
    progressLine +
    mailedLine
  );
}

// 通知交換單發起者：有人交出 want / 已換滿 / 溢出進信箱
function notifySwapCreator(client: Client, result: Extract<SwapResult, { ok: true }>) {
  const l = result.listing;
  const wantName = itemAccess.itemLabel(result.want.type, result.want.key, result.sold);
  let msg =
    `🔄 你的物物交換單 **#${l.listing_id}** 有人交出 ${wantName}！\n` +
    (result.completed
      ? `🎉 已換滿 **${result.want.qty.toLocaleString()} / ${result.want.qty.toLocaleString()}**，交換結束。`
      : `目前進度 **${result.newFilled.toLocaleString()} / ${result.want.qty.toLocaleString()}**（尚缺 ${result.remaining.toLocaleString()}）`);
  if (result.wantMailed > 0) {
    msg += `\n📬 背包放不下，其中 ${result.wantMailed} 個已暫存到你的信箱，請用 \`/信箱 物品\` 領取。`;
  }
  marketplaceService.dmUser(client, l.seller_id, msg);
}

function bidFailContainer(result: LooseResult<Extract<BidResult, { ok: false }>>, amount: number) {
  const container = new ContainerBuilder().setAccentColor(0xe74c3c);
  const safeAmount = Number.isFinite(amount) ? amount.toLocaleString() : "—";

  const blocks = {
    not_found: {
      title: "❌ 找不到這個競標",
      detail: "可能剛好已被別人標走或已結標。",
      hint: "用 /市集 逛攤 找其他競標。",
    },
    ended: {
      title: "⌛ 競標已結束",
      detail: "這件競標品已過期或已成交。",
      hint: "用 /市集 逛攤 看現在還在進行的競標。",
    },
    own_listing: {
      title: "❌ 不能對自己的競標出價",
      detail: "這是你自己掛的攤位。",
      hint: "想取消的話，用 /市集 我的攤位 點下架。",
    },
    too_low: {
      title: "❌ 出價太低",
      detail:
        `需要至少：**${(result.required || 0).toLocaleString()}** ${COIN_EMOJI}\n` +
        `你出價：**${safeAmount}** ${COIN_EMOJI}`,
      hint: "每次至少需加價 5%（minBidIncrementRate）。",
    },
    insufficient_coins: {
      title: "❌ 餘額不足",
      detail:
        `出價需要：**${safeAmount}** ${COIN_EMOJI}（含手續費）\n` +
        `你目前有：**${(result.balance || 0).toLocaleString()}** ${COIN_EMOJI}`,
      hint: "去 /打工 或 /挖礦 賺一點再回來。",
    },
    grant_failed: {
      title: "❌ 出價失敗",
      detail: "扣款時發生問題。",
      hint: "稍後再試一次。",
    },
    race: {
      title: "⚡ 出價被人搶先",
      detail: "剛好有人同時出價，目前最高已不是你了。",
      hint: "刷新頁面查看最新價格後再試。",
    },
  };
  const b = blocks[result.reason as keyof typeof blocks] || {
    title: "🔧 出價失敗",
    detail: "發生未預期的錯誤。",
    hint: "稍後再試或回報舒舒。",
  };
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`# ${b.title}`)
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`${b.detail}\n-# ${b.hint}`)
  );
  return container;
}

function bidSuccessButtons() {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(VIEW_MYBIDS_ID)
      .setLabel("我的競標")
      .setEmoji("🏷️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(VIEW_BROWSE_ID)
      .setLabel("查看市集")
      .setEmoji("🏪")
      .setStyle(ButtonStyle.Secondary)
  );
}

function buyoutSuccessButtons() {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(VIEW_BROWSE_ID)
      .setLabel("再逛逛市集")
      .setEmoji("🏪")
      .setStyle(ButtonStyle.Secondary)
  );
}

function buildBidResultView(result: LooseResult<BidResult>, amount: number) {
  if (!result.ok) {
    return { components: [bidFailContainer(result, amount)] };
  }

  const l = result.listing;
  const item = marketplaceService.resolveListingItem(l);
  const itemLabelText = itemAccess.itemLabel(item.item_type, item.item_key, l.qty);
  const bagPhrase =
    item.item_type === "fish" ? "魚已放進你的魚袋 🎣"
    : item.item_type === "veggie" ? "農產品已放進你的菜籃 🌾"
    : "礦石已放進你的背包 🎒";
  if (result.buyout) {
    const container = new ContainerBuilder()
      .setAccentColor(0x2ecc71)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 💰 直接成交！\n` +
            `你以一口價 **${(l.current_bid as number).toLocaleString()}** ${COIN_EMOJI} 買下 ` +
            `**#${l.listing_id}** ${itemLabelText}！\n` +
            bagPhrase
        )
      )
      .addActionRowComponents(buyoutSuccessButtons());
    return { components: [container] };
  }

  const expiresEpoch = Math.floor(new Date(l.expires_at).getTime() / 1000);
  const buyoutLine = l.buyout_price
    ? `\n💰 出到 **${l.buyout_price.toLocaleString()}** ${COIN_EMOJI} 可直接成交。`
    : "";
  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ✅ 出價成功\n` +
          `你對 **#${l.listing_id}** ${itemLabelText} 出價 ` +
          `**${(l.current_bid as number).toLocaleString()}** ${COIN_EMOJI}，目前最高！\n` +
          `截止 <t:${expiresEpoch}:R>，若被超越會自動退款。${buyoutLine}`
      )
    )
    .addActionRowComponents(bidSuccessButtons());
  return { components: [container] };
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["market_"] as const;

export = Object.assign(handleMarketInteraction, { customIdPrefixes });
