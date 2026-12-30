// 公會商店的貨架：由週次和公會 id 算出來，不存資料庫。
import crypto from "crypto";
import { guildShop } from "../../../config";
import { getItem, type ShopItem, type ShopItemType } from "../../shop/catalog";
import { isModuleEnabled } from "../../guildSettings/service";
import { parseOpenAt } from "../../town/access";
import { DateTime } from "luxon";

const TZ = "Asia/Taipei";

interface OfferDef {
  id: string;
  exclusive?: boolean;
  /** 成員付的價格 */
  price: number;
  weeklyLimit: number;
  /** 沿用一般商店的商品 */
  shopItemId?: string;
  /** 一般商店的說明講的是一次買多份，這裡另外寫 */
  description?: string;
  item?: Omit<ShopItem, "type"> & { type: ShopItemType };
  colors?: { key: string; name: string; hex: string }[];
  /** 伺服器關掉這個模組就不上架 */
  module?: string;
}

export interface ShelfOffer {
  id: string;
  exclusive: boolean;
  weeklyLimit: number;
  listPrice: number;
  price: number;
  /** 金庫每件補貼的金額 */
  subsidy: number;
  /** 交給 buyItem 的商品，price 已經換成成員價 */
  item: ShopItem;
}

export function guildShopOpenAt(): number | null {
  return parseOpenAt((process.env.GUILD_SHOP_OPEN_AT || guildShop.openAt).trim());
}

export function isGuildShopLive(): boolean {
  const at = guildShopOpenAt();
  return guildShop.enabled && at !== null && Date.now() >= at;
}

const startOfWeek = (now: number) => DateTime.fromMillis(now).setZone(TZ).startOf("week");

export const shopWeek = (now = Date.now()) => startOfWeek(now).toFormat("kkkk-'W'WW");
export const nextRotation = (now = Date.now()) => startOfWeek(now).plus({ weeks: 1 }).toMillis();

const weekIndex = (now: number) =>
  Math.round(startOfWeek(now).setZone("utc", { keepLocalTime: true }).toMillis() / (7 * 24 * 60 * 60 * 1000));

const hash = (text: string) => crypto.createHash("sha256").update(text).digest().readUInt32BE(0);

function toOffer(def: OfferDef, variant: number): ShelfOffer {
  const base = def.shopItemId ? getItem(def.shopItemId) : (def.item as ShopItem | undefined);
  if (!base) throw new Error(`公會商店商品 ${def.id} 找不到對應的商店商品`);
  const color = def.colors?.[variant % def.colors.length];
  const item: ShopItem = {
    ...base,
    id: color ? `guild_color_${color.key}` : `guild_${def.id}`,
    name: color ? `🎨 公會限定・${color.name}` : base.name,
    description: def.description ?? base.description,
    price: def.price,
    // 上限改由公會商店的每週限購管，一般商店的每日上限不適用
    payload: color
      ? { hex: color.hex, roleName: `🏰 ${color.name}` }
      : { ...base.payload, dailyLimit: undefined },
  };
  return {
    id: def.id,
    exclusive: !!def.exclusive,
    weeklyLimit: def.weeklyLimit,
    listPrice: base.price,
    price: def.price,
    subsidy: Math.max(0, base.price - def.price),
    item,
  };
}

/** 每週一樣公會限定加幾樣一般商品；一般商品輪完一圈才會重複 */
export function shelfOf(club: { guild_club_id: string; guildId: string }, now = Date.now()): ShelfOffer[] {
  const defs = (guildShop.offers as OfferDef[]).filter((o) => !o.module || isModuleEnabled(club.guildId, o.module));
  const seed = hash(club.guild_club_id);
  const week = weekIndex(now);
  const exclusives = defs.filter((o) => o.exclusive);
  const commons = defs
    .filter((o) => !o.exclusive)
    .sort((a, b) => hash(club.guild_club_id + a.id) - hash(club.guild_club_id + b.id));

  const turn = week + (seed % exclusives.length);
  const picked = [toOffer(exclusives[turn % exclusives.length], Math.floor(turn / exclusives.length))];
  const count = Math.min(guildShop.commonPerWeek, commons.length);
  for (let i = 0; i < count; i++) picked.push(toOffer(commons[(week * count + i) % commons.length], 0));
  return picked;
}
