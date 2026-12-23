import { mining, fishing, farming } from "../../config";
import orePriceEngine = require("../oreMarket/orePriceEngine");
import type { MarketItemType, MarketListing } from "../../types/db";
import type { MiningProfileDoc } from "../../types/db";

export const TYPES: MarketItemType[] = ["ore", "fish", "veggie"];

/**
 * config 的礦石 / 魚 / 作物都是 JSON 字面值（key 是固定聯集），但這裡的 key 來自
 * DB 裡的掛單，可能是已下架的舊 key，所以統一走 Record<string, ItemDef> 查表。
 */
export interface ItemDef {
  name?: string;
  emoji?: string;
  price?: number;
}

type AnyItemType = MarketItemType | "crop" | string | null | undefined;

// 把 marketplaceService 與 itemCatalog 共用的 "veggie" 別名一起接住。
// 不認得的 type 回 null（轉換前是原樣回傳，但所有讀取端都只比對這三種，等價）。
export function normalizeType(type: MarketItemType | "crop"): MarketItemType;
export function normalizeType(type: AnyItemType): MarketItemType | null;
export function normalizeType(type: AnyItemType): MarketItemType | null {
  if (type === "crop") return "veggie";
  if (type === "ore" || type === "fish" || type === "veggie") return type;
  return null;
}

export function bagField(itemType: AnyItemType, key: string): string | null {
  const t = normalizeType(itemType);
  if (t === "ore") return `backpack.${key}`;
  if (t === "fish") return `fish_bag.${key}`;
  if (t === "veggie") return `veggie_bag.${key}`;
  return null;
}

export function bagName(itemType: AnyItemType): string {
  const t = normalizeType(itemType);
  if (t === "fish") return "魚袋";
  if (t === "veggie") return "菜籃";
  return "背包";
}

export function bagEmoji(itemType: AnyItemType): string {
  const t = normalizeType(itemType);
  if (t === "fish") return "🎣";
  if (t === "veggie") return "🌾";
  return "🎒";
}

export function getItemDef(itemType: AnyItemType, key: string | null | undefined): ItemDef | null {
  const t = normalizeType(itemType);
  if (!key) return null;
  if (t === "ore") return (mining?.ores as Record<string, ItemDef> | undefined)?.[key] || null;
  if (t === "fish") return (fishing?.fish as Record<string, ItemDef> | undefined)?.[key] || null;
  if (t === "veggie") return (farming?.crops as Record<string, ItemDef> | undefined)?.[key] || null;
  return null;
}

// 基礎價（給 fee / 最低售價計算用）
export function basePrice(itemType: AnyItemType, key: string | null | undefined): number {
  const t = normalizeType(itemType);
  if (!key) return 0;
  if (t === "ore") return (mining?.ores as Record<string, ItemDef> | undefined)?.[key]?.price || 0;
  if (t === "fish") return (fishing?.fish as Record<string, ItemDef> | undefined)?.[key]?.price || 0;
  if (t === "veggie") return orePriceEngine.cropBasePrice(key);
  return 0;
}

export function getInventoryQty(
  profile: MiningProfileDoc | null | undefined,
  itemType: AnyItemType,
  key: string | null | undefined,
): number {
  const t = normalizeType(itemType);
  if (!key) return 0;
  if (t === "ore") return profile?.backpack?.[key] || 0;
  if (t === "fish") return (profile?.fish_bag as Record<string, number>)?.[key] || 0;
  if (t === "veggie") return (profile?.veggie_bag as Record<string, number>)?.[key] || 0;
  return 0;
}

// 物品是否有背包容量限制（只有 ore 走 backpack）
export function isCapacityLimited(itemType: AnyItemType): boolean {
  return normalizeType(itemType) === "ore";
}

/** @param qty 帶數量時顯示「×N」，不帶就只顯示名稱 */
export function itemLabel(
  itemType: AnyItemType,
  key: string | null | undefined,
  qty: number | null = null,
): string {
  const def = getItemDef(itemType, key) || {};
  const base = `${def.emoji || "📦"} ${def.name || key || "未知物品"}`;
  return qty != null ? `${base} ×${qty}` : base;
}

export function allChoices(): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const [key, def] of Object.entries((mining?.ores || {}) as Record<string, ItemDef>)) {
    if (!def.price) continue;
    out.push({ name: `⛏️ ${def.name}（礦石）`, value: `ore:${key}` });
  }
  for (const [key, def] of Object.entries((fishing?.fish || {}) as Record<string, ItemDef>)) {
    out.push({ name: `🐟 ${def.name}（魚類）`, value: `fish:${key}` });
  }
  for (const [key, def] of Object.entries((farming?.crops || {}) as Record<string, ItemDef>)) {
    out.push({ name: `🌾 ${def.name}（農產品）`, value: `veggie:${key}` });
  }
  return out.slice(0, 25);
}

export function parseChoice(value: unknown): { type: MarketItemType; key: string } | null {
  if (typeof value !== "string" || !value.includes(":")) return null;
  const [rawType, key] = value.split(":");
  const type = normalizeType(rawType);
  if (!type || !TYPES.includes(type)) return null;
  if (!getItemDef(type, key)) return null;
  return { type, key };
}

/** 掛單實際在交易的物品；item_type / item_key 之外還要接住各單型的 legacy 欄位。 */
export interface ListingItem {
  item_type: MarketItemType;
  item_key: string;
}

/**
 * 從 listing 解析「實際在交易的物品」，相容舊資料。
 * marketplaceService 與 marketplaceView 都走這一份（以前兩邊各有一份複本）。
 */
export function resolveListingItem(listing: MarketListing): ListingItem;
export function resolveListingItem(listing: MarketListing | null | undefined): ListingItem | null;
export function resolveListingItem(listing: MarketListing | null | undefined): ListingItem | null {
  if (!listing) return null;
  if (listing.item_type === "fish" || listing.fish_key) {
    return { item_type: "fish", item_key: listing.fish_key || listing.item_key || "" };
  }
  if (listing.item_type === "veggie" || listing.veggie_key) {
    return { item_type: "veggie", item_key: listing.veggie_key || listing.item_key || "" };
  }
  return { item_type: "ore", item_key: listing.ore || listing.item_key || "" };
}

/** want 單的付款物品；回 null 表示 pay_kind = coin。 */
export function resolveListingPayItem(
  listing: MarketListing | null | undefined,
): (ListingItem & { qty: number }) | null {
  if (!listing) return null;
  if (listing.pay_item_type) {
    return {
      item_type: listing.pay_item_type,
      item_key: listing.pay_item_key || "",
      qty: listing.pay_qty || 0,
    };
  }
  if (listing.pay_ore) {
    return { item_type: "ore", item_key: listing.pay_ore, qty: listing.pay_qty || 0 };
  }
  return null;
}
