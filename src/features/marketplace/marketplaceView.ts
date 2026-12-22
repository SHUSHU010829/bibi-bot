import {
  ContainerBuilder,
  TextDisplayBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { guildWarehouse } from "../../config";
import { COIN_EMOJI } from "../../constants/coin";
import * as itemAccess from "./itemAccess";
import { resolveListingItem, resolveListingPayItem } from "./itemAccess";
import type { MarketItemType, MarketListing, MarketListingType } from "../../types/db";
import type { WithId } from "mongodb";

/** 畫面上拿到的掛單：DB 讀出來的 WithId，或剛建立還沒回寫 _id 的 doc */
type Listing = MarketListing | WithId<MarketListing>;

/** swap 的 give / want（建單時一定成對寫入） */
type SwapSide = { type: MarketItemType; key: string; qty: number };

/** 逛攤清單的篩選狀態（"all" = 不篩） */
export interface BrowseFilters {
  listingType?: MarketListingType | "all";
  itemType?: MarketItemType | "all";
}

/** 清單類畫面的回傳：Components v2 的 Container + flags */
export interface ViewPayload {
  container: ContainerBuilder;
  rows: never[];
  flags: MessageFlags;
}

/** 二次確認面板：Container + 一排確認 / 取消鈕（ephemeral） */
export interface ConfirmPayload {
  container: ContainerBuilder;
  row: ActionRowBuilder<ButtonBuilder>;
  flags: number;
}

export type ConfirmAction = "buy" | "accept" | "fulfill" | "cancel";

/** marketplaceService.getBulkPreview 的成功支 */
export interface BulkPreview {
  listing: Listing;
  item: itemAccess.ListingItem;
  have: number;
  remaining: number;
  sellable: number;
}

/** marketplaceService.getBulkSellPreview 的成功支 */
export interface BulkSellPreview {
  listing: Listing;
  item: itemAccess.ListingItem;
  unit: number;
  remaining: number;
  balance: number;
  buyable: number;
}

/** marketplaceService.getSwapPreview 的成功支 */
export interface SwapPreview {
  listing: Listing;
  give: SwapSide;
  want: SwapSide;
  haveWant: number;
  remainingWant: number;
  sellable: number;
  giveForSellable: number;
  filledWant: number;
}

// customId 前綴常數（與 handleMarketInteraction 共用）
export const BUY_PREFIX      = "market_buy_";
export const ACCEPT_PREFIX   = "market_accept_";
export const FULFILL_PREFIX  = "market_fulfill_";
export const BID_PREFIX      = "market_bid_";
// 收購：賣給他 → 預覽面板 → 一鍵賣出 / 自訂數量
export const BULK_SELL_PREFIX    = "market_bulksell_";
export const BULK_CONFIRM_PREFIX = "market_bulkconfirm_";
export const BULK_CUSTOM_PREFIX  = "market_bulkcustom_";
export const BULK_MODAL_PREFIX   = "market_bulkmodal_";
// 賣單（賣單）：購買 → 預覽面板 → 一鍵買入 / 自訂數量
export const BULKSELL_BUY_PREFIX     = "market_bsbuy_";
export const BULKSELL_CONFIRM_PREFIX = "market_bsconfirm_";
export const BULKSELL_CUSTOM_PREFIX  = "market_bscustom_";
export const BULKSELL_MODAL_PREFIX   = "market_bsmodal_";
// 物物交換（swap）：賣給他 → 預覽面板 → 一鍵換出 / 自訂數量
export const SWAP_SELL_PREFIX    = "market_swapsell_";
export const SWAP_CONFIRM_PREFIX = "market_swapconfirm_";
export const SWAP_CUSTOM_PREFIX  = "market_swapcustom_";
export const SWAP_MODAL_PREFIX   = "market_swapmodal_";
// 續租：market_renew_<ownerId>_<listingId>_<days>
export const RENEW_PREFIX = "market_renew_";
// CANCEL 格式：market_cancel_<sellerId>_<listingId>（owner 驗證在 handler，渲染時也只給賣家看）
export const CANCEL_PREFIX   = "market_cancel_";
export const CONFIRM_BUY     = "market_confirm_buy_";
export const CONFIRM_ACCEPT  = "market_confirm_accept_";
export const CONFIRM_FULFILL = "market_confirm_fulfill_";
export const CONFIRM_CANCEL  = "market_confirm_cancel_";
export const ABORT_ID        = "market_abort";
export const PAGE_PREV       = "market_page_prev_";
export const PAGE_NEXT       = "market_page_next_";
export const REFRESH_ID      = "market_refresh_";
export const VIEW_BROWSE_ID  = "market_view_browse";
export const VIEW_MYSTALL_ID = "market_view_mystall";
export const VIEW_MYBIDS_ID  = "market_view_mybids";
export const VIEW_BARTER_ID  = "market_view_barter";

export function oreLabel(oreKey: string | null | undefined): string {
  const def = itemAccess.getItemDef("ore", oreKey) || {};
  return `${def.emoji || "⛏️"} ${def.name || oreKey || "未知物品"}`;
}

// 統一 item 顯示：依 item_type 決定礦石/魚/農產品
export function itemLabel(listing: Listing): string {
  if (listing.listing_type === "guild_sell") {
    const def =
      (guildWarehouse?.items as Record<string, itemAccess.ItemDef> | undefined)?.[
        listing.item_id || ""
      ] || {};
    return `${def.emoji || "📦"} ${def.name || listing.item_id || "未知物品"}`;
  }
  const item = resolveListingItem(listing);
  return itemAccess.itemLabel(item.item_type, item.item_key);
}

// 市集篩選器 customId 前綴
export const FILTER_TYPE_ID = "market_filter_type";
export const FILTER_ITEM_ID = "market_filter_item";

function typeLabel(type: MarketListingType): string {
  const map: Record<string, string> = {
    sell: "賣出",
    barter: "換物",
    want: "徵求",
    auction: "競標",
    guild_sell: "公會寄售",
    bulk: "收購",
    bulk_sell: "賣單",
    swap: "物物交換",
  };
  return map[type] || type;
}

function typeBadge(type: MarketListingType): string {
  const map: Record<string, string> = {
    sell: "💰",
    barter: "🔄",
    want: "📋",
    auction: "🏷️",
    guild_sell: "🏰",
    bulk: "🛒",
    bulk_sell: "📦",
    swap: "🔄",
  };
  return map[type] || "📦";
}

// 收購進度條：▰ 已收 / ▱ 未收（固定 10 格）
function progressBar(filled: number, total: number): string {
  const t = Math.max(1, total);
  const ratio = Math.max(0, Math.min(1, filled / t));
  const done = Math.round(ratio * 10);
  return "▰".repeat(done) + "▱".repeat(10 - done);
}

// 組單筆掛單的文字敘述
export function listingText(l: Listing): string {
  const expiresEpoch = Math.floor(new Date(l.expires_at).getTime() / 1000);
  const badge = typeBadge(l.listing_type);
  const titleLine = l.title ? `📌 ${l.title}\n` : "";
  const header = `${titleLine}**${badge} #${l.listing_id} ・ ${typeLabel(l.listing_type)}**`;

  if (l.listing_type === "sell") {
    return (
      `${header}\n` +
      `${itemLabel(l)} ×${l.qty}　💰 **${(l.price || 0).toLocaleString()}** ${COIN_EMOJI}\n` +
      `賣家：${l.seller_name || "?"}　截止 <t:${expiresEpoch}:R>`
    );
  }
  if (l.listing_type === "guild_sell") {
    return (
      `${header}\n` +
      `${itemLabel(l)} ×${l.qty}　💰 **${(l.price || 0).toLocaleString()}** ${COIN_EMOJI}\n` +
      `🏰 ${l.guild_club_name || "公會"}（上架：${l.seller_name || "?"}）　截止 <t:${expiresEpoch}:R>\n` +
      `-# 收益全額進公會金庫`
    );
  }
  if (l.listing_type === "barter") {
    return (
      `${header}\n` +
      `${oreLabel(l.ore)} ×${l.qty} 換 ${oreLabel(l.want_ore)} ×${l.want_qty}\n` +
      `掛單：${l.seller_name || "?"}　截止 <t:${expiresEpoch}:R>`
    );
  }
  if (l.listing_type === "want") {
    const wantItem = resolveListingItem(l);
    const payItem = resolveListingPayItem(l);
    const wantStr = itemAccess.itemLabel(wantItem.item_type, wantItem.item_key, l.qty);
    const payStr = payItem
      ? itemAccess.itemLabel(payItem.item_type, payItem.item_key, payItem.qty)
      : `**${(l.pay_coin || 0).toLocaleString()}** ${COIN_EMOJI}`;
    return (
      `${header}\n` +
      `徵求 ${wantStr}　付 ${payStr}\n` +
      `發單：${l.seller_name || "?"}　截止 <t:${expiresEpoch}:R>`
    );
  }
  if (l.listing_type === "bulk") {
    const item = resolveListingItem(l);
    const filled = l.filled_qty || 0;
    const remaining = Math.max(0, l.qty - filled);
    return (
      `${header}\n` +
      `收購 ${itemAccess.itemLabel(item.item_type, item.item_key)}　每個 **${(l.unit_price || 0).toLocaleString()}** ${COIN_EMOJI}\n` +
      `${progressBar(filled, l.qty)} **${filled.toLocaleString()} / ${l.qty.toLocaleString()}**（尚缺 ${remaining.toLocaleString()}）\n` +
      `發單：${l.seller_name || "?"}　截止 <t:${expiresEpoch}:R>`
    );
  }
  if (l.listing_type === "bulk_sell") {
    const item = resolveListingItem(l);
    const filled = l.filled_qty || 0;
    const remaining = Math.max(0, l.qty - filled);
    return (
      `${header}\n` +
      `出售 ${itemAccess.itemLabel(item.item_type, item.item_key)}　每個 **${(l.unit_price || 0).toLocaleString()}** ${COIN_EMOJI}\n` +
      `${progressBar(filled, l.qty)} **${filled.toLocaleString()} / ${l.qty.toLocaleString()}**（尚餘 ${remaining.toLocaleString()}）\n` +
      `賣家：${l.seller_name || "?"}　截止 <t:${expiresEpoch}:R>`
    );
  }
  if (l.listing_type === "swap") {
    const give = (l.give || {}) as Partial<SwapSide>;
    const want = (l.want || {}) as Partial<SwapSide>;
    const filled = l.filled_qty || 0;
    const wantTotal = want.qty || 0;
    const remaining = Math.max(0, wantTotal - filled);
    const giveLabel = itemAccess.itemLabel(give.type, give.key);
    const wantLabel = itemAccess.itemLabel(want.type, want.key);
    return (
      `${header}\n` +
      `收 ${wantLabel} ×${wantTotal.toLocaleString()}　付 ${giveLabel} ×${(give.qty || 0).toLocaleString()}\n` +
      `${progressBar(filled, wantTotal)} **${filled.toLocaleString()} / ${wantTotal.toLocaleString()}**（尚缺 ${remaining.toLocaleString()}）\n` +
      `發單：${l.seller_name || "?"}　截止 <t:${expiresEpoch}:R>`
    );
  }
  if (l.listing_type === "auction") {
    const item = resolveListingItem(l);
    const bidLine = l.current_bid
      ? `目前最高：**${l.current_bid.toLocaleString()}** ${COIN_EMOJI}（${l.bidder_name || "匿名"}）`
      : `起標：**${(l.start_price || 0).toLocaleString()}** ${COIN_EMOJI}（尚無人出價）`;
    const buyoutLine = l.buyout_price
      ? `　💰 一口價 **${l.buyout_price.toLocaleString()}** ${COIN_EMOJI}` : "";
    return (
      `${header}\n` +
      `${itemAccess.itemLabel(item.item_type, item.item_key, l.qty)}\n` +
      `${bidLine}${buyoutLine}\n` +
      `賣家：${l.seller_name || "?"}　截止 <t:${expiresEpoch}:R>`
    );
  }
  return header;
}

// 組單筆掛單對應的操作按鈕（作為 Section 右側配件，與該筆掛單同排）
function listingAccessoryButton(
  l: Listing,
  viewerIsSeller = false,
): ButtonBuilder | null {
  if (viewerIsSeller) {
    // 賣家自己看到的攤位：只顯示下架鈕，customId 嵌入 sellerId 供 handler 驗證
    return new ButtonBuilder()
      .setCustomId(`${CANCEL_PREFIX}${l.seller_id}_${l.listing_id}`)
      .setLabel("下架")
      .setEmoji("🗑️")
      .setStyle(ButtonStyle.Danger);
  }

  if (l.listing_type === "sell" || l.listing_type === "guild_sell") {
    return new ButtonBuilder()
      .setCustomId(`${BUY_PREFIX}${l.listing_id}`)
      .setLabel("購買")
      .setEmoji(l.listing_type === "guild_sell" ? "🏰" : "💰")
      .setStyle(ButtonStyle.Success);
  }
  if (l.listing_type === "barter") {
    return new ButtonBuilder()
      .setCustomId(`${ACCEPT_PREFIX}${l.listing_id}`)
      .setLabel("接受交換")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Primary);
  }
  if (l.listing_type === "want") {
    return new ButtonBuilder()
      .setCustomId(`${FULFILL_PREFIX}${l.listing_id}`)
      .setLabel("賣給他")
      .setEmoji("📋")
      .setStyle(ButtonStyle.Primary);
  }
  if (l.listing_type === "bulk") {
    return new ButtonBuilder()
      .setCustomId(`${BULK_SELL_PREFIX}${l.listing_id}`)
      .setLabel("賣給他")
      .setEmoji("🛒")
      .setStyle(ButtonStyle.Primary);
  }
  if (l.listing_type === "bulk_sell") {
    return new ButtonBuilder()
      .setCustomId(`${BULKSELL_BUY_PREFIX}${l.listing_id}`)
      .setLabel("購買")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Success);
  }
  if (l.listing_type === "swap") {
    return new ButtonBuilder()
      .setCustomId(`${SWAP_SELL_PREFIX}${l.listing_id}`)
      .setLabel("賣給他")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Primary);
  }
  if (l.listing_type === "auction") {
    return new ButtonBuilder()
      .setCustomId(`${BID_PREFIX}${l.listing_id}`)
      .setLabel("出價")
      .setEmoji("🏷️")
      .setStyle(ButtonStyle.Primary);
  }
  return null;
}

// 把 filter 狀態編碼進翻頁 customId，格式：<prefix><page>:<listingType>:<itemType>
// 例：market_page_next_2:sell:fish
function encodePageId(
  prefix: string,
  page: number,
  { listingType = "all", itemType = "all" }: BrowseFilters = {},
): string {
  return `${prefix}${page}:${listingType}:${itemType}`;
}

// ─── 逛攤清單 ─────────────────────────────────────────────────────────────────
// filters: { listingType: "all"|"sell"|"barter"|"want"|"auction", itemType: "all"|"ore"|"fish" }
// viewerId：用來判斷某筆掛單是否屬於觀看者，是的話按鈕改顯示下架（owner gating at render time）
export function buildBrowseView(
  listings: Listing[],
  total: number,
  page: number,
  pageSize: number,
  filters: BrowseFilters = {},
  viewerId: string | null = null,
): ViewPayload {
  const { listingType = "all", itemType = "all" } = filters;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const container = new ContainerBuilder()
    .setAccentColor(0xe1b12c)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🏪 市集\n` +
        (total === 0
          ? "目前沒有符合條件的掛單。"
          : `共 **${total}** 筆掛單・第 ${page + 1} / ${totalPages} 頁`)
      )
    );

  // ── 篩選器 ──
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(FILTER_TYPE_ID)
        .setPlaceholder("📋 交易類型篩選")
        .addOptions([
          { label: "全部類型",    value: "all",        default: listingType === "all" },
          { label: "🛒 收購", value: "bulk",       default: listingType === "bulk" },
          { label: "📦 賣單", value: "bulk_sell",  default: listingType === "bulk_sell" },
          { label: "🔄 物物交換", value: "swap",       default: listingType === "swap" },
          { label: "🏷️ 競標",    value: "auction",    default: listingType === "auction" },
          { label: "🏰 公會寄售", value: "guild_sell", default: listingType === "guild_sell" },
        ])
    )
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(FILTER_ITEM_ID)
        .setPlaceholder("📦 物品類別篩選")
        .addOptions([
          { label: "全部物品", value: "all",    default: itemType === "all" },
          { label: "⛏️ 礦石",  value: "ore",    default: itemType === "ore" },
          { label: "🐟 魚類",  value: "fish",   default: itemType === "fish" },
          { label: "🌾 作物",  value: "veggie", default: itemType === "veggie" },
        ])
    )
  );

  if (listings.length === 0) {
    return { container, rows: [], flags: MessageFlags.IsComponentsV2 };
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large)
  );

  // 每筆掛單一個區塊：左側敘述 + 右側操作鈕（同排），區塊之間以分隔線分開
  listings.forEach((l, idx) => {
    const viewerIsSeller = !!viewerId && l.seller_id === viewerId;
    const btn = listingAccessoryButton(l, viewerIsSeller);
    if (btn) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(listingText(l)))
          .setButtonAccessory(btn)
      );
    } else {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(listingText(l))
      );
    }
    if (idx < listings.length - 1) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
      );
    }
  });

  // 底部控制列：翻頁 + 重整（customId 包含當前 filter/頁碼狀態）
  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large)
  );
  const pageRow = new ActionRowBuilder<ButtonBuilder>();
  if (totalPages > 1 && page > 0) {
    pageRow.addComponents(
      new ButtonBuilder()
        .setCustomId(encodePageId(PAGE_PREV, page - 1, { listingType, itemType }))
        .setLabel("◀ 上一頁")
        .setStyle(ButtonStyle.Secondary)
    );
  }
  pageRow.addComponents(
    new ButtonBuilder()
      .setCustomId(encodePageId(REFRESH_ID, page, { listingType, itemType }))
      .setLabel("重整")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary)
  );
  if (totalPages > 1 && page + 1 < totalPages) {
    pageRow.addComponents(
      new ButtonBuilder()
        .setCustomId(encodePageId(PAGE_NEXT, page + 1, { listingType, itemType }))
        .setLabel("下一頁 ▶")
        .setStyle(ButtonStyle.Secondary)
    );
  }
  container.addActionRowComponents(pageRow);

  return { container, rows: [], flags: MessageFlags.IsComponentsV2 };
}

// ─── 公開掛單卡（可隨成交進度即時更新）─────────────────────────────────────────
// 給頻道其他玩家看目前兜售/收購進度：成交、收滿、下架、到期時就地更新這張卡。
export function buildLiveListingCard(l: Listing): ContainerBuilder {
  const active = l.status === "active";
  let statusTag = "";
  if (l.status === "sold") {
    statusTag = l.listing_type === "bulk" ? "✅ 已收滿" : l.listing_type === "swap" ? "✅ 已換滿" : "✅ 已售完";
  } else if (l.status === "expired") {
    statusTag = "⌛ 已到期";
  } else if (l.status === "cancelled") {
    statusTag = "🗑️ 已下架";
  } else if (l.status === "settling") {
    statusTag = "⏳ 結算中";
  }

  const container = new ContainerBuilder().setAccentColor(active ? 0x2980b9 : 0x95a5a6);
  const body = listingText(l) + (statusTag ? `\n**${statusTag}**` : "");
  const btn = active ? listingAccessoryButton(l, false) : null;
  if (btn) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
        .setButtonAccessory(btn)
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  }
  return container;
}

// ─── 我的攤位 ─────────────────────────────────────────────────────────────────
export function buildMyStallView(listings: Listing[]): ViewPayload {
  const container = new ContainerBuilder()
    .setAccentColor(0x9b59b6)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        listings.length === 0
          ? "# 🏪 我的攤位\n目前沒有掛單，去用 `/市集` 指令掛一筆吧！"
          : `# 🏪 我的攤位\n共 **${listings.length}** 筆 active 掛單`
      )
    );

  if (listings.length === 0) {
    return { container, rows: [], flags: MessageFlags.IsComponentsV2 };
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large)
  );
  // 每筆掛單一個區塊：左側敘述 + 右側下架鈕（同排），區塊之間以分隔線分開
  listings.forEach((l, idx) => {
    const btn = listingAccessoryButton(l, true);
    if (btn) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(listingText(l)))
          .setButtonAccessory(btn)
      );
    } else {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(listingText(l))
      );
    }
    if (idx < listings.length - 1) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
      );
    }
  });
  return { container, rows: [], flags: MessageFlags.IsComponentsV2 };
}

// ─── 我的競標：我目前是最高出價者的競標 listing ─────────────────────────────
export function buildMyBidsView(listings: Listing[]): ViewPayload {
  const container = new ContainerBuilder()
    .setAccentColor(0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        listings.length === 0
          ? "# 🏷️ 我的競標\n你目前不是任何競標的最高出價者。\n-# 用 `/市集 逛攤` 找競標品。"
          : `# 🏷️ 我的競標\n共 **${listings.length}** 件正領先中`
      )
    );

  if (listings.length === 0) {
    return { container, rows: [], flags: MessageFlags.IsComponentsV2 };
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large)
  );

  listings.forEach((l, idx) => {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(listingText(l))
    );
    if (idx < listings.length - 1) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
      );
    }
  });

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 若被超越會自動退款並私訊通知；到期最高者得標。"
    )
  );
  return { container, rows: [], flags: MessageFlags.IsComponentsV2 };
}

// ─── 二次確認面板（ephemeral）────────────────────────────────────────────────
export function buildConfirmView(listing: Listing, action: ConfirmAction): ConfirmPayload {
  let content = "";

  if (action === "buy") {
    const guildLine =
      listing.listing_type === "guild_sell"
        ? `\n🏰 來自 ${listing.guild_club_name || "公會"}（收益全額進公會金庫）`
        : "";
    content =
      `## 確認購買？\n` +
      `**#${listing.listing_id}** ${itemLabel(listing)} ×${listing.qty}${guildLine}\n` +
      `💰 **${(listing.price || 0).toLocaleString()}** ${COIN_EMOJI} 將從你的帳戶扣除（成交後不退）`;
  } else if (action === "accept") {
    content =
      `## 確認接受換礦？\n` +
      `**#${listing.listing_id}** 你給出 ${oreLabel(listing.want_ore)} ×${listing.want_qty}\n` +
      `換取 ${oreLabel(listing.ore)} ×${listing.qty}`;
  } else if (action === "fulfill") {
    const wantItem = resolveListingItem(listing);
    const payItem = resolveListingPayItem(listing);
    const payStr = payItem
      ? itemAccess.itemLabel(payItem.item_type, payItem.item_key, payItem.qty)
      : `**${(listing.pay_coin || 0).toLocaleString()}** ${COIN_EMOJI}`;
    content =
      `## 確認賣出？\n` +
      `**#${listing.listing_id}** 你給出 ${itemAccess.itemLabel(wantItem.item_type, wantItem.item_key, listing.qty)}\n` +
      `收取 ${payStr}`;
  } else if (action === "cancel") {
    content =
      `## 確認下架？\n` +
      `**#${listing.listing_id}** ${listingText(listing).split("\n")[1] || ""}\n` +
      `-# 託管的礦石／金幣將退回你的帳戶`;
  }

  const confirmPrefix = {
    buy: CONFIRM_BUY,
    accept: CONFIRM_ACCEPT,
    fulfill: CONFIRM_FULFILL,
    cancel: CONFIRM_CANCEL,
  }[action] || "market_confirm_";

  const container = new ContainerBuilder()
    .setAccentColor(0xe67e22)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${confirmPrefix}${listing.listing_id}`)
      .setLabel("✅ 確定")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(ABORT_ID)
      .setLabel("❌ 取消")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    container,
    row,
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  };
}

// ─── 競標出價 modal ───────────────────────────────────────────────────────────
export const BID_MODAL_PREFIX = "market_bidmodal_";

export function buildBidModal(listingId: string, listing?: Listing | null): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(`${BID_MODAL_PREFIX}${listingId}`)
    .setTitle(`對 #${listingId} 競標`);
  const input = new TextInputBuilder()
    .setCustomId("bid_amount")
    .setLabel("出價金額（🪙）")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(12)
    .setPlaceholder(
      listing?.buyout_price
        ? `最低 ${listing.current_bid ? listing.current_bid + 1 : listing.start_price}，一口價 ${listing.buyout_price}`
        : `最低 ${listing?.current_bid ? listing.current_bid + 1 : listing?.start_price || 1}`
    );
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

// ─── 收購：賣出預覽面板（ephemeral）──────────────────────────────────────
// preview: { listing, item, have, remaining, sellable }
export function buildBulkFulfillView(preview: BulkPreview): ConfirmPayload {
  const { listing: l, item, have, remaining, sellable } = preview;
  const unit = l.unit_price || 0;
  const filled = l.filled_qty || 0;
  const itemName = itemAccess.itemLabel(item.item_type, item.item_key);
  const payout = sellable * unit;

  const container = new ContainerBuilder().setAccentColor(0x16a085);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 🛒 賣給收購單 **#${l.listing_id}**\n` +
        `收購 ${itemName}　每個 **${unit.toLocaleString()}** ${COIN_EMOJI}\n` +
        `${progressBar(filled, l.qty)} **${filled.toLocaleString()} / ${l.qty.toLocaleString()}**（尚缺 ${remaining.toLocaleString()}）`
    )
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `你持有 ${itemName} ×**${have.toLocaleString()}**\n` +
        `一鍵賣出 **${sellable.toLocaleString()}** 個 → +**${payout.toLocaleString()}** ${COIN_EMOJI}\n` +
        `-# 想留一些可按「自訂數量」。`
    )
  );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${BULK_CONFIRM_PREFIX}${l.listing_id}`)
      .setLabel(`賣出 ${sellable.toLocaleString()}（+${payout.toLocaleString()}）`)
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`${BULK_CUSTOM_PREFIX}${l.listing_id}`)
      .setLabel("自訂數量")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(ABORT_ID)
      .setLabel("取消")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    container,
    row,
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  };
}

export function buildBulkQtyModal(listingId: string, sellable: number): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(`${BULK_MODAL_PREFIX}${listingId}`)
    .setTitle(`賣給 #${listingId}`);
  const input = new TextInputBuilder()
    .setCustomId("bulk_qty")
    .setLabel("要賣出的數量")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(9)
    .setPlaceholder(`最多可賣 ${sellable}`);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

// ─── 賣單：買入預覽面板（ephemeral）──────────────────────────────────────
// preview: { listing, item, unit, remaining, balance, affordable, capRoom, buyable }
export function buildBulkSellBuyView(preview: BulkSellPreview): ConfirmPayload {
  const { listing: l, item, unit, remaining, balance, buyable } = preview;
  const filled = l.filled_qty || 0;
  const itemName = itemAccess.itemLabel(item.item_type, item.item_key);
  const cost = buyable * unit;

  const container = new ContainerBuilder().setAccentColor(0x2980b9);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 📦 向賣單單 **#${l.listing_id}** 購買\n` +
        `出售 ${itemName}　每個 **${unit.toLocaleString()}** ${COIN_EMOJI}\n` +
        `${progressBar(filled, l.qty)} **${filled.toLocaleString()} / ${l.qty.toLocaleString()}**（尚餘 ${remaining.toLocaleString()}）`
    )
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `你的餘額 **${balance.toLocaleString()}** ${COIN_EMOJI}\n` +
        `一鍵買入 **${buyable.toLocaleString()}** 個 → −**${cost.toLocaleString()}** ${COIN_EMOJI}\n` +
        `-# 想少買一些可按「自訂數量」。礦石背包放不下會自動進信箱。`
    )
  );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${BULKSELL_CONFIRM_PREFIX}${l.listing_id}`)
      .setLabel(`買入 ${buyable.toLocaleString()}（−${cost.toLocaleString()}）`)
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`${BULKSELL_CUSTOM_PREFIX}${l.listing_id}`)
      .setLabel("自訂數量")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(ABORT_ID)
      .setLabel("取消")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    container,
    row,
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  };
}

export function buildBulkSellQtyModal(listingId: string, buyable: number): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(`${BULKSELL_MODAL_PREFIX}${listingId}`)
    .setTitle(`向 #${listingId} 購買`);
  const input = new TextInputBuilder()
    .setCustomId("bulk_qty")
    .setLabel("要買入的數量")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(9)
    .setPlaceholder(`最多可買 ${buyable}`);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

// ─── 物物交換：交出預覽面板（ephemeral）──────────────────────────────────────
// preview: { listing, give, want, haveWant, remainingWant, sellable, giveForSellable, filledWant }
export function buildSwapFulfillView(preview: SwapPreview): ConfirmPayload {
  const { listing: l, give, want, haveWant, remainingWant, sellable, giveForSellable, filledWant } = preview;
  const wantName = itemAccess.itemLabel(want.type, want.key);
  const giveName = itemAccess.itemLabel(give.type, give.key);

  const container = new ContainerBuilder().setAccentColor(0x9b59b6);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 🔄 賣給物物交換單 **#${l.listing_id}**\n` +
        `對方收 ${wantName}，付 ${giveName}（總量 ${give.qty.toLocaleString()} 換 ${want.qty.toLocaleString()}）\n` +
        `${progressBar(filledWant, want.qty)} **${filledWant.toLocaleString()} / ${want.qty.toLocaleString()}**（尚缺 ${remainingWant.toLocaleString()}）`
    )
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `你持有 ${wantName} ×**${haveWant.toLocaleString()}**\n` +
        `一鍵交出 **${sellable.toLocaleString()}** 個 → 領 ${giveName} ×**${giveForSellable.toLocaleString()}**\n` +
        `-# 依比例撥付，交越多領越多；礦石放不下會自動進信箱。`
    )
  );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${SWAP_CONFIRM_PREFIX}${l.listing_id}`)
      .setLabel(`交出 ${sellable.toLocaleString()}（領 ${giveForSellable.toLocaleString()}）`)
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`${SWAP_CUSTOM_PREFIX}${l.listing_id}`)
      .setLabel("自訂數量")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(ABORT_ID)
      .setLabel("取消")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    container,
    row,
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  };
}

export function buildSwapQtyModal(listingId: string, sellable: number): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(`${SWAP_MODAL_PREFIX}${listingId}`)
    .setTitle(`賣給 #${listingId}`);
  const input = new TextInputBuilder()
    .setCustomId("bulk_qty")
    .setLabel("要交出的數量")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(9)
    .setPlaceholder(`最多可交 ${sellable}`);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}
