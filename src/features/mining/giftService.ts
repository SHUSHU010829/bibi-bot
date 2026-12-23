import { DateTime } from "luxon";
import type { Client } from "discord.js";
import { mining, gift } from "../../config";
import { getOrCreate, backpackCapacity, backpackUsed } from "./miningProfile";
import { priceOf } from "./overflowConfirm";
import * as itemRegistry from "../economy/itemRegistry";
import type { RegistryEntry, ResolvedItem } from "../economy/itemRegistry";
import grantCoins = require("../economy/grantCoins");
import { requireIsoDate } from "../../utils/isoDate";
import logger = require("../../utils/logger");

const TZ = "Asia/Taipei";
const DEFAULT_CATEGORIES = ["ore", "crop", "fish", "seed", "fertilizer", "material"];

interface GiftConfig {
  enabled?: boolean;
  dailyMaxGives?: number;
  itemCategories?: string[];
}

function giveCfg(): GiftConfig {
  return gift || {};
}

function todayISO(): string {
  return requireIsoDate(DateTime.now().setZone(TZ));
}

// 可贈送的物品分類（材料類）。要開放更多類別改 gift.json 的 itemCategories 即可。
function giftableCategories(): string[] {
  return giveCfg().itemCategories || DEFAULT_CATEGORIES;
}

function isGiftable(item: ResolvedItem | null | undefined): boolean {
  return !!item && giftableCategories().includes(item.category);
}

// /贈送 的完整可選清單（選單與輸入解析共用同一份來源）。
export function listGiftable(): RegistryEntry[] {
  const cats = giftableCategories();
  return itemRegistry.listAll().filter((it) => cats.includes(it.category));
}

/** 待收訊息裡存下來的物品：舊資料只有 { type, key }，新資料帶 registry value */
export interface OfferItem {
  value?: string;
  type?: string;
  key?: string;
}

// offer.item 早期只存 { type, key }（那時只送得出礦石／作物／魚），
// 現在一律存 registry value；讀舊資料時補回來。
export function offerValue(item: OfferItem | null | undefined): string {
  return item?.value || itemRegistry.bagValue(item?.type as string, item?.key as string);
}

// 待收訊息用的中文品名。查不到定義（物品下架）也不會印出英文 id。
export function offerLabel(item: OfferItem | null | undefined): string {
  return itemRegistry.labelOf(offerValue(item)) || "❔ 已下架物品";
}

export interface GiftArgs {
  giverId: string;
  guildId: string;
  value: string;
  qty: number;
}

export type PrecheckGiftResult =
  | { ok: false; reason: "disabled" | "no_item" | "bad_qty" }
  | { ok: false; reason: "not_giftable"; item: ResolvedItem; label: string }
  | { ok: false; reason: "daily_limit"; usedToday: number; dailyMax: number; resetEpoch: number }
  | { ok: false; reason: "insufficient"; have: number; item: ResolvedItem; label: string }
  | {
      ok: true;
      item: ResolvedItem;
      label: string;
      have: number;
      usedToday: number;
      dailyMax: number;
    };

/** 贈送前的唯讀驗證：不動任何資料。 */
export async function precheckGift(
  client: Client,
  { giverId, guildId, value, qty }: GiftArgs,
): Promise<PrecheckGiftResult> {
  const c = giveCfg();
  if (!mining.enabled || !c.enabled) return { ok: false, reason: "disabled" };
  if (!client.miningProfilesCollection) return { ok: false, reason: "disabled" };

  const item = itemRegistry.resolve(value);
  if (!item) return { ok: false, reason: "no_item" };
  if (!isGiftable(item)) return { ok: false, reason: "not_giftable", item, label: item.label };
  if (!Number.isFinite(qty) || qty <= 0) return { ok: false, reason: "bad_qty" };

  const giver = await getOrCreate(client, giverId, guildId);
  const today = todayISO();
  const usedToday = giver.gift_date === today ? giver.gift_count || 0 : 0;
  const dailyMax = c.dailyMaxGives ?? 3;
  if (usedToday >= dailyMax) {
    const resetAt = DateTime.now().setZone(TZ).plus({ days: 1 }).startOf("day");
    return {
      ok: false,
      reason: "daily_limit",
      usedToday,
      dailyMax,
      resetEpoch: Math.floor(resetAt.toSeconds()),
    };
  }

  const have = itemRegistry.ownedQty(giver, value);
  if (have < qty) return { ok: false, reason: "insufficient", have, item, label: item.label };

  return { ok: true, item, label: item.label, have, usedToday, dailyMax };
}

export type HoldGiftResult =
  | Extract<PrecheckGiftResult, { ok: false }>
  | { ok: true; item: ResolvedItem; label: string; usedToday: number; dailyMax: number };

/**
 * 託管：扣送禮方的物品 + 消耗當日贈送次數（尚未交付給收禮方）。
 * 收禮方按「收下」才 deliverGift；拒收 / 逾時則 refundGift 退回物品與次數。
 */
export async function holdGift(
  client: Client,
  { giverId, guildId, value, qty }: GiftArgs,
): Promise<HoldGiftResult> {
  const pre = await precheckGift(client, { giverId, guildId, value, qty });
  if (!pre.ok) return pre;

  if (!(await itemRegistry.take(client, giverId, guildId, value, qty))) {
    return { ok: false, reason: "insufficient", have: pre.have, item: pre.item, label: pre.label };
  }

  await client.miningProfilesCollection.updateOne(
    { userId: giverId, guildId },
    { $set: { gift_date: todayISO(), gift_count: pre.usedToday + 1, updatedAt: new Date() } }
  );

  return {
    ok: true,
    item: pre.item,
    label: pre.label,
    usedToday: pre.usedToday + 1,
    dailyMax: pre.dailyMax,
  };
}

export type DeliverGiftResult =
  | { ok: false; reason: "no_item" }
  | {
      ok: true;
      item: ResolvedItem;
      label: string;
      deliveredQty: number;
      overflowQty: number;
      overflowCoins: number;
    };

// 交付物品給收禮方（收下時呼叫）。礦石若對方背包放不下，溢出折系統收購價金幣
// （只有礦石占背包格數，其餘物品沒有容量問題）。
export async function deliverGift(
  client: Client,
  {
    recipientId,
    recipientName,
    guildId,
    value,
    qty,
  }: { recipientId: string; recipientName?: string; guildId: string; value: string; qty: number },
): Promise<DeliverGiftResult> {
  const item = itemRegistry.resolve(value);
  if (!item) return { ok: false, reason: "no_item" };

  // 先確保收禮方的 profile 存在且欄位齊全，避免 grant 的 upsert 生出殘缺文件。
  const recipient = await getOrCreate(client, recipientId, guildId);

  let deliveredQty = qty;
  let overflowQty = 0;
  if (item.kind === "bag" && item.type === "ore") {
    const cap = backpackCapacity(recipient, mining);
    const used = backpackUsed(recipient);
    const space = Math.max(0, cap - used);
    if (used + qty > cap) {
      deliveredQty = space;
      overflowQty = qty - space;
    }
  }
  const overflowCoins =
    overflowQty > 0 && item.kind === "bag" ? priceOf(item.key) * overflowQty : 0;

  if (deliveredQty > 0) {
    await itemRegistry.grant(client, recipientId, guildId, value, deliveredQty);
  }
  if (overflowCoins > 0) {
    await grantCoins(client, {
      userId: recipientId,
      guildId,
      username: recipientName,
      amount: overflowCoins,
      source: "gift_overflow",
      meta: { value, overflowQty },
    }).catch((e) => logger.error(`gift overflow grantCoins: ${e}`));
  }

  return { ok: true, item, label: item.label, deliveredQty, overflowQty, overflowCoins };
}

// 退回託管的物品給送禮方（拒收 / 逾時 / 交付失敗時呼叫），並退還當日贈送次數。
export async function refundGift(
  client: Client,
  { giverId, guildId, value, qty }: GiftArgs,
): Promise<{ ok: true }> {
  await itemRegistry.grant(client, giverId, guildId, value, qty);

  const giver = await client.miningProfilesCollection
    .findOne({ userId: giverId, guildId })
    .catch(() => null);
  if (giver && giver.gift_date === todayISO() && (giver.gift_count || 0) > 0) {
    await client.miningProfilesCollection.updateOne(
      { userId: giverId, guildId },
      { $inc: { gift_count: -1 }, $set: { updatedAt: new Date() } }
    );
  }
  return { ok: true };
}
