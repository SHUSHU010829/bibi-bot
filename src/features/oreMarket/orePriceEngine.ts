import type { Client } from "discord.js";
import type { OreMarketPriceDoc, PriceMap } from "../../types/db";

import { DateTime } from "luxon";
import { mining, fishing, farming } from "../../config";
import logger = require("../../utils/logger");

// Phase F — 每日礦石市價波動引擎
//
// 設計重點：
// - 價格由「日期 + 礦石 key」seeded random 決定，全服一致、同一天重算結果不變。
// - 首次讀取當日價格時 freeze 進 OreMarketPrices（凍結當下用的基礎價），
//   之後就算 config 基礎價調整，歷史價格仍維持當天實際使用值，供走勢查詢正確。
// - 沒有 DB（client 未注入 collection）時仍可純函式計算，方便測試與降級。

const DEFAULT_TZ = "Asia/Taipei";

/** 一天的行情：沒有 DB 時 persisted 為 false，純用計算值 */
interface DailyPrices {
  date: string;
  prices: PriceMap;
  factors: PriceMap;
  persisted: boolean;
}

/** 走勢查詢的一點 */
interface PricePoint {
  date: string;
  price: number;
}

function marketCfg() {
  return (mining && mining.oreMarket) || {};
}

function oreDefs(): Record<string, { price?: number } | undefined> {
  return ((mining && mining.ores) || {}) as unknown as Record<string, { price?: number }>;
}

// 穩定字串雜湊（djb2 變體），讓每種礦石有獨立 seed 偏移，
// 不受 ores 物件的鍵順序或數量影響。
function hashStr(str: string): number {
  let h = 5381;
  for (let i = 0; i < str.length; i += 1) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h >>> 0;
}

// mulberry32 — 由整數 seed 產生確定性 PRNG（回傳 0~1）
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function timezone(): string {
  return marketCfg().timezone || DEFAULT_TZ;
}

// 取得指定時區的「今天」字串 YYYYMMDD
export function todayDate(tz: string = timezone()): string {
  return DateTime.now().setZone(tz).toFormat("yyyyMMdd");
}

// 由日期字串 + 礦石 key 推導當日浮動係數（預設 0.70 ~ 1.30）
export function factorFor(dateStr: string, oreKey: string): number {
  const cfg = marketCfg();
  const min = typeof cfg.minFactor === "number" ? cfg.minFactor : 0.7;
  const max = typeof cfg.maxFactor === "number" ? cfg.maxFactor : 1.3;
  const dateInt = parseInt(dateStr, 10) || 0;
  const seed = (dateInt ^ hashStr(oreKey)) >>> 0;
  const rng = mulberry32(seed);
  return min + rng() * (max - min);
}

// 計算指定日期所有礦石的收購價（純函式，不碰 DB）
export function computePrices(dateStr: string): { prices: PriceMap; factors: PriceMap } {
  const prices: PriceMap = {};
  const factors: PriceMap = {};
  for (const [key, def] of Object.entries(oreDefs())) {
    const base = def?.price || 0;
    const factor = factorFor(dateStr, key);
    // 最低保底 1 幣，避免基礎價極低時被四捨五入成 0
    prices[key] = Math.max(1, Math.round(base * factor));
    factors[key] = factor;
  }
  return { prices, factors };
}

// 取得（必要時 freeze）某日的收購價。回傳 { date, prices, factors, persisted }
export async function getDailyPrices(
  client: Client | null,
  dateStr: string = todayDate(),
): Promise<DailyPrices> {
  const computed = computePrices(dateStr);
  const col = client && client.oreMarketPricesCollection;
  if (!col) {
    return { date: dateStr, prices: computed.prices, factors: computed.factors, persisted: false };
  }

  const existing = await col.findOne({ date: dateStr }).catch(() => null);
  if (existing && existing.prices) {
    return {
      date: dateStr,
      prices: existing.prices,
      factors: existing.factors || computed.factors,
      persisted: true,
    };
  }

  // 首次讀取 → 凍結當日價格（idempotent，靠 date unique index）
  await col
    .updateOne(
      { date: dateStr },
      {
        $setOnInsert: {
          date: dateStr,
          prices: computed.prices,
          factors: computed.factors,
          createdAt: new Date(),
        },
      },
      { upsert: true },
    )
    .catch((e) => logger.warn(`[MARKET] freeze 當日價格失敗 date=${dateStr}: ${(e as Error)?.message || e}`));

  return { date: dateStr, prices: computed.prices, factors: computed.factors, persisted: true };
}

// 取得單一礦石今日收購價；無 DB 或無紀錄時 fallback 到基礎價。
export async function getOrePrice(
  client: Client | null,
  oreKey: string,
  dateStr: string = todayDate(),
): Promise<number> {
  const def = oreDefs()[oreKey];
  const base = def ? def.price || 0 : 0;
  const { prices } = await getDailyPrices(client, dateStr);
  const price = prices && typeof prices[oreKey] === "number" ? prices[oreKey] : base;
  return price;
}

// 取得某礦石近 N 天價格走勢（由舊到新）。回傳 [{ date, price }]
export async function getPriceHistory(
  client: Client | null,
  oreKey: string,
  days = 7,
): Promise<PricePoint[]> {
  const col = client && client.oreMarketPricesCollection;
  if (!col) return [];
  const docs = await col
    .find({})
    .sort({ date: -1 })
    .limit(days)
    .toArray()
    .catch(() => [] as OreMarketPriceDoc[]);
  return docs
    .map((d) => (typeof d.prices?.[oreKey] === "number"
      ? { date: d.date, price: d.prices[oreKey] }
      : null))
    .filter((d): d is PricePoint => d !== null)
    .reverse();
}

// 清掉超過保留天數的歷史價格
export async function pruneOld(
  client: Client | null,
  retentionDays: number = marketCfg().retentionDays || 90,
): Promise<number> {
  const col = client && client.oreMarketPricesCollection;
  if (!col) return 0;
  const cutoff = DateTime.now()
    .setZone(timezone())
    .minus({ days: retentionDays })
    .toFormat("yyyyMMdd");
  const res = await col.deleteMany({ date: { $lt: cutoff } }).catch(() => null);
  return res ? res.deletedCount || 0 : 0;
}

// ── 魚類市價（Phase S4）─────────────────────────────────────────────────────
// 與礦石使用同一套 seeded random 機制，key 前綴 "fish_" 與礦石隔離。
// 魚價存於同一份 OreMarketPrices document 的 fishPrices / fishFactors 欄位。

function fishDefs() {
  return (fishing && fishing.fish) || {};
}

export function computeFishPrices(dateStr: string): { prices: PriceMap; factors: PriceMap } {
  const cfg = marketCfg(); // 沿用礦石的 minFactor / maxFactor 設定
  const min = typeof cfg.minFactor === "number" ? cfg.minFactor : 0.7;
  const max = typeof cfg.maxFactor === "number" ? cfg.maxFactor : 1.3;
  const prices: PriceMap = {};
  const factors: PriceMap = {};
  for (const [key, def] of Object.entries(fishDefs())) {
    const base = def.price || 0;
    const dateInt = parseInt(dateStr, 10) || 0;
    const seed = (dateInt ^ hashStr(`fish_${key}`)) >>> 0;
    const rng = mulberry32(seed);
    const factor = min + rng() * (max - min);
    prices[key] = Math.max(1, Math.round(base * factor));
    factors[key] = factor;
  }
  return { prices, factors };
}

export async function getDailyFishPrices(
  client: Client | null,
  dateStr: string = todayDate(),
): Promise<DailyPrices> {
  const computed = computeFishPrices(dateStr);
  const col = client && client.oreMarketPricesCollection;
  if (!col) {
    return { date: dateStr, prices: computed.prices, factors: computed.factors, persisted: false };
  }

  const existing = await col.findOne({ date: dateStr }).catch(() => null);
  if (existing && existing.fishPrices) {
    return {
      date: dateStr,
      prices: existing.fishPrices,
      factors: existing.fishFactors || computed.factors,
      persisted: true,
    };
  }

  // Freeze（與礦石不干擾：fish 用 $set，礦石用 $setOnInsert）
  await col
    .updateOne(
      { date: dateStr },
      {
        $setOnInsert: { date: dateStr, createdAt: new Date() },
        $set: { fishPrices: computed.prices, fishFactors: computed.factors },
      },
      { upsert: true }
    )
    .catch((e) => logger.warn(`[MARKET] freeze 魚類市價失敗 date=${dateStr}: ${(e as Error)?.message || e}`));

  return { date: dateStr, prices: computed.prices, factors: computed.factors, persisted: true };
}

// 取得某魚近 N 天價格走勢（由舊到新）
export async function getFishPriceHistory(
  client: Client | null,
  fishKey: string,
  days = 7,
): Promise<PricePoint[]> {
  const col = client && client.oreMarketPricesCollection;
  if (!col) return [];
  const docs = await col
    .find({})
    .sort({ date: -1 })
    .limit(days)
    .toArray()
    .catch(() => [] as OreMarketPriceDoc[]);
  return docs
    .map((d) => (typeof d.fishPrices?.[fishKey] === "number"
      ? { date: d.date, price: d.fishPrices[fishKey] }
      : null))
    .filter((d): d is PricePoint => d !== null)
    .reverse();
}

// ── 農產品市價 ─────────────────────────────────────────────────────────────
// 與礦石／魚類使用同一套 seeded random 機制，key 前綴 "crop_" 隔離。
// 作物價存於同一份 OreMarketPrices document 的 cropPrices / cropFactors 欄位。

function cropDefs(): Record<string, { payout?: number[] } | undefined> {
  return ((farming && farming.crops) || {}) as unknown as Record<string, { payout?: number[] }>;
}

export function cropBasePrice(key: string): number {
  const explicit = (farming?.sellPrices as Record<string, number | undefined>)?.[key];
  if (typeof explicit === "number") return explicit;
  const def = cropDefs()[key];
  if (!def) return 0;
  const lo = Array.isArray(def.payout) ? def.payout[0] : null;
  const hi = Array.isArray(def.payout) ? def.payout[1] : null;
  if (typeof lo === "number" && typeof hi === "number") {
    return Math.round((lo + hi) / 2);
  }
  return 0;
}

function cropMarketCfg() {
  return (farming && farming.cropMarket) || marketCfg();
}

export function computeCropPrices(dateStr: string): { prices: PriceMap; factors: PriceMap } {
  const cfg = cropMarketCfg();
  const min = typeof cfg.minFactor === "number" ? cfg.minFactor : 0.7;
  const max = typeof cfg.maxFactor === "number" ? cfg.maxFactor : 1.3;
  const prices: PriceMap = {};
  const factors: PriceMap = {};
  for (const key of Object.keys(cropDefs())) {
    const base = cropBasePrice(key);
    const dateInt = parseInt(dateStr, 10) || 0;
    const seed = (dateInt ^ hashStr(`crop_${key}`)) >>> 0;
    const rng = mulberry32(seed);
    const factor = min + rng() * (max - min);
    prices[key] = Math.max(1, Math.round(base * factor));
    factors[key] = factor;
  }
  return { prices, factors };
}

export async function getDailyCropPrices(
  client: Client | null,
  dateStr: string = todayDate(),
): Promise<DailyPrices> {
  const computed = computeCropPrices(dateStr);
  const col = client && client.oreMarketPricesCollection;
  if (!col) {
    return { date: dateStr, prices: computed.prices, factors: computed.factors, persisted: false };
  }

  const existing = await col.findOne({ date: dateStr }).catch(() => null);
  if (existing && existing.cropPrices) {
    return {
      date: dateStr,
      prices: existing.cropPrices,
      factors: existing.cropFactors || computed.factors,
      persisted: true,
    };
  }

  await col
    .updateOne(
      { date: dateStr },
      {
        $setOnInsert: { date: dateStr, createdAt: new Date() },
        $set: { cropPrices: computed.prices, cropFactors: computed.factors },
      },
      { upsert: true }
    )
    .catch((e) => logger.warn(`[MARKET] freeze 農產品行情失敗 date=${dateStr}: ${(e as Error)?.message || e}`));

  return { date: dateStr, prices: computed.prices, factors: computed.factors, persisted: true };
}

export async function getCropPrice(
  client: Client | null,
  cropKey: string,
  dateStr: string = todayDate(),
): Promise<number> {
  const base = cropBasePrice(cropKey);
  const { prices } = await getDailyCropPrices(client, dateStr);
  const price = prices && typeof prices[cropKey] === "number" ? prices[cropKey] : base;
  return price;
}

export async function getCropPriceHistory(
  client: Client | null,
  cropKey: string,
  days = 7,
): Promise<PricePoint[]> {
  const col = client && client.oreMarketPricesCollection;
  if (!col) return [];
  const docs = await col
    .find({})
    .sort({ date: -1 })
    .limit(days)
    .toArray()
    .catch(() => [] as OreMarketPriceDoc[]);
  return docs
    .map((d) => (typeof d.cropPrices?.[cropKey] === "number"
      ? { date: d.date, price: d.cropPrices[cropKey] }
      : null))
    .filter((d): d is PricePoint => d !== null)
    .reverse();
}
