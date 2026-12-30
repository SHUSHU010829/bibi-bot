import "colors";
import crypto from "crypto";
import type { Client, GuildMember } from "discord.js";
import { DateTime } from "luxon";
import { bank, coinSystem } from "../../config";
import grantCoins from "../economy/grantCoins";
import * as creditService from "./creditService";
import type { CreditTier } from "./creditService";
import { applySellTaper } from "../town/sellTaper";
import * as loanService from "./loanService";
import type { GoldDepositDoc, GoldHoldingDoc } from "../../types/db";

// 黃金存摺（純金）：純金是高單價貴金屬，價格獨立於便宜的黃金礦，每日 seeded 浮動、全服一致。
// 純金無法直接把礦丟進來，必須用「黃金礦 + 煤炭（燃料）精煉」才能入庫（見 refine）。
// 金庫持有量以「克」記；買/賣才動用錢包，精煉只消耗挖礦原料。

interface GoldTerm {
  days: number;
  rate: number;
}

interface GoldConfig {
  enabled?: boolean;
  unitLabel?: string;
  emoji?: string;
  basePrice?: number;
  minFactor?: number;
  maxFactor?: number;
  buySpread?: number;
  sellSpread?: number;
  minTradeUnits?: number;
  maxTradeUnits?: number;
  vault?: {
    enabled?: boolean;
    baseCapacity?: number;
    grace?: {
      enabled?: boolean;
      days?: number;
      cronSchedule?: string;
      timezone?: string;
      dmEnabled?: boolean;
      remindIntervalHours?: number;
      startupDelayMs?: number;
    };
  };
  refine?: {
    enabled?: boolean;
    oreKey?: string;
    orePerUnit?: number;
    coalKey?: string;
    coalPerUnit?: number;
    maxBatch?: number;
  };
  term?: {
    enabled?: boolean;
    maxActivePerUser?: number;
    minUnits?: number;
    earlyWithdrawPenaltyRate?: number;
    terms?: GoldTerm[];
  };
  [key: string]: unknown;
}

// JSON 推論出來是逐條的 literal union，在這裡 cast 一次。
function cfg(): GoldConfig {
  return (bank?.gold || {}) as unknown as GoldConfig;
}

function timezone(): string {
  return coinSystem?.daily?.resetTimezone || "Asia/Taipei";
}

function todayDate(): string {
  return DateTime.now().setZone(timezone()).toFormat("yyyyMMdd");
}

function hashStr(str: string): number {
  let h = 5381;
  for (let i = 0; i < str.length; i += 1) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h >>> 0;
}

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

// 純金每日現貨價：由日期 seed 決定，同一天全服固定。
function spotPrice(dateStr: string = todayDate()): number {
  const c = cfg();
  const base = c.basePrice ?? 3000;
  const min = typeof c.minFactor === "number" ? c.minFactor : 0.96;
  const max = typeof c.maxFactor === "number" ? c.maxFactor : 1.04;
  const dateInt = parseInt(dateStr, 10) || 0;
  const rng = mulberry32((dateInt ^ hashStr("bank_gold")) >>> 0);
  const factor = min + rng() * (max - min);
  return Math.max(1, Math.round(base * factor));
}

// 不吃參數：舊版簽章是 getPrices()，但 buy / sell 這兩個呼叫端多傳了 client
// 進來（一直被忽略），轉型別時一併清掉。
function quoteFor(spot: number) {
  const buySpread = cfg().buySpread ?? 0.04;
  const sellSpread = cfg().sellSpread ?? 0.04;
  return {
    spot,
    buy: Math.max(1, Math.round(spot * (1 + buySpread))),
    sell: Math.max(1, Math.round(spot * (1 - sellSpread))),
  };
}

async function getPrices() {
  return { ...quoteFor(spotPrice()), date: todayDate() };
}

async function getHolding(client: Client, userId: string, guildId: string): Promise<number> {
  const col = client.goldHoldingsCollection;
  if (!col) return 0;
  const doc = await col.findOne({ userId, guildId }).catch(() => null);
  return doc?.units || 0;
}

// 加庫存並累計成本：unitCost = 每克入庫成本（買進價 / 精煉現貨價 / 定存還原成本）。
// 平均成本採「移動平均」：只存來源（units 總量 + costBasis 總成本），均價與損益都讀取時才算。
async function addHolding(
  client: Client,
  userId: string,
  guildId: string,
  delta: number,
  unitCost = 0,
  refinedUnits = 0,
): Promise<number> {
  const col = client.goldHoldingsCollection;
  const now = new Date();
  const inc: { units: number; costBasis?: number; refinedUnits?: number } = { units: delta };
  if (refinedUnits > 0) inc.refinedUnits = refinedUnits;
  if (delta > 0 && unitCost > 0) inc.costBasis = Math.round(delta * unitCost);
  const res = await col.findOneAndUpdate(
    { userId, guildId },
    {
      $inc: inc,
      $setOnInsert: { userId, guildId, createdAt: now },
      $set: { updatedAt: now },
    },
    { upsert: true, returnDocument: "after" },
  );
  return res?.units || 0;
}

// 有條件扣減：庫存足夠才扣，避免並發把庫存扣成負數（憑空變幣）。
// 同步按均價扣掉對應成本（costBasis），回傳被扣掉的成本 removedCost 供顯示損益 / 回滾。
type DeductResult =
  | { ok: false }
  | { ok: true; holding: number; removedCost: number; avgCost: number; removedRefined: number };

async function tryDeduct(
  client: Client,
  userId: string,
  guildId: string,
  units: number,
): Promise<DeductResult> {
  const col = client.goldHoldingsCollection;
  const doc = await col.findOne({ userId, guildId }).catch(() => null);
  const have = doc?.units || 0;
  if (have < units) return { ok: false };
  const costBasis = doc?.costBasis || 0;
  const avgCost = have > 0 ? costBasis / have : 0;
  const removedCost = Math.round(avgCost * units);
  const removedRefined = Math.min(units, doc?.refinedUnits || 0);
  const res = await col.findOneAndUpdate(
    {
      userId,
      guildId,
      units: { $gte: units },
      ...(removedRefined > 0 ? { refinedUnits: { $gte: removedRefined } } : {}),
    },
    {
      $inc: {
        units: -units,
        costBasis: -removedCost,
        ...(removedRefined > 0 ? { refinedUnits: -removedRefined } : {}),
      },
      $set: { updatedAt: new Date() },
    },
    { returnDocument: "after" },
  );
  // mongodb v6 的 findOneAndUpdate 直接回文件；沒命中（並發已被扣光）時是 null，
  // 舊寫法 `res.value || res` 在這裡會對 null 取屬性而整支拋 TypeError。
  const updated = res;
  if (!updated) return { ok: false };
  // 全數賣光後成本歸零，避免比例四捨五入的殘值長期累積。
  // units 在 $inc 之後必定存在；型別上仍是選填，所以顯式判 null（原本的
  // `updated.units <= 0` 在 undefined 時是 false，等同不進這個分支）。
  const holding = updated.units;
  if (holding != null && holding <= 0 && (updated.costBasis || 0) !== 0) {
    await col.updateOne({ userId, guildId }, { $set: { costBasis: 0 } }).catch(() => {});
    updated.costBasis = 0;
  }
  return { ok: true as const, holding: holding ?? 0, removedCost, avgCost, removedRefined };
}

// ── 金庫容量 ────────────────────────────────────────────────────────────────
// 金庫存量有上限，純金不能無限囤：放不下的財富只能留在錢包，照樣被每週財富稅課到。
// 容量＝基礎容量＋信用評等加成，讀取時即時算（compute-on-read，不寫進 DB）。
function vaultCfg(): NonNullable<GoldConfig["vault"]> {
  return cfg().vault || {};
}

async function getCapacity(
  client: Client,
  userId: string,
  guildId: string,
  member?: GuildMember | null,
): Promise<number> {
  const v = vaultCfg();
  if (v.enabled === false) return Infinity;
  const base = v.baseCapacity ?? 200;
  if (!bank?.credit?.enabled) return base;
  const limits = await creditService.getLimits(client, userId, guildId, member);
  return base + (limits.tier?.vaultBonus || 0);
}

// 最高信用評等能開到的容量（文案用，不要在各處寫死數字）。
function maxCapacity(): { capacity: number; tier: CreditTier | undefined } {
  const base = vaultCfg().baseCapacity ?? 200;
  const top = creditService.tiers().at(-1);
  return { capacity: base + (top?.vaultBonus || 0), tier: top };
}

// 定存鎖倉的克數也算佔用容量，否則定存會變成繞過上限的無限倉庫。
async function getLockedUnits(client: Client, userId: string, guildId: string): Promise<number> {
  const col = client.goldDepositsCollection;
  if (!col) return 0;
  const rows = await col
    .aggregate([
      { $match: { userId, guildId, status: "active" } },
      { $group: { _id: null, units: { $sum: "$units" } } },
    ] as const)
    .toArray()
    .catch(() => [] as { _id: null; units: number }[]);
  return rows[0]?.units || 0;
}

async function getVaultStatus(
  client: Client,
  userId: string,
  guildId: string,
  member?: GuildMember | null,
) {
  const [position, locked, capacity] = await Promise.all([
    getPosition(client, userId, guildId),
    getLockedUnits(client, userId, guildId),
    getCapacity(client, userId, guildId, member),
  ]);
  const used = position.units + locked;
  const free = Number.isFinite(capacity) ? Math.max(0, capacity - used) : Infinity;
  const over = Number.isFinite(capacity) && used > capacity;
  return {
    units: position.units,
    locked,
    used,
    capacity,
    free,
    limited: Number.isFinite(capacity),
    over,
    // 超出的克數裡，鎖在定存的那部分只能等到期（claimTerm 會自動折現），現在賣不掉。
    overUnits: over ? used - capacity : 0,
    overSellable: over ? Math.min(used - capacity, position.units) : 0,
    graceDeadline: position.overCapDeadline,
  };
}

// 讀取黃金部位：持有量、總成本、移動平均成本。
async function getPosition(client: Client, userId: string, guildId: string) {
  const col = client.goldHoldingsCollection;
  if (!col) return { units: 0, costBasis: 0, avgCost: 0 };
  const doc = await col.findOne({ userId, guildId }).catch(() => null);
  const units = doc?.units || 0;
  const costBasis = doc?.costBasis || 0;
  return {
    units,
    costBasis,
    avgCost: units > 0 ? costBasis / units : 0,
    overCapDeadline: doc?.overCapDeadline || null,
  };
}

interface TradeOpts {
  userId: string;
  guildId: string;
  username?: string;
  member?: GuildMember | null;
  avatarHash?: string | null;
  units: number;
}

// 買進黃金：扣錢包、加金庫。回傳 { ok, reason, ... }。
async function buy(
  client: Client,
  { userId, guildId, username, member, avatarHash, units }: TradeOpts,
) {
  const c = cfg();
  const min = c.minTradeUnits ?? 1;
  const max = c.maxTradeUnits ?? 2000;
  if (units < min || units > max) {
    return { ok: false as const, reason: "range" as const, min, max };
  }
  const vault = await getVaultStatus(client, userId, guildId, member);
  if (units > vault.free) {
    return { ok: false as const, reason: "capacity" as const, vault };
  }
  const prices = await getPrices();
  const cost = units * prices.buy;
  const before = await client.userCoinsCollection.findOne({ userId, guildId });
  const balance = before?.totalCoins || 0;
  if (balance < cost) {
    return { ok: false as const, reason: "balance" as const, cost, balance, prices };
  }
  const debit = await grantCoins(client, {
    userId,
    guildId,
    username,
    avatarHash,
    amount: -cost,
    source: "gold_buy",
    member,
    meta: { units, unitPrice: prices.buy },
  });
  if (!debit) return { ok: false as const, reason: "debit" as const };
  const holding = await addHolding(client, userId, guildId, units, prices.buy);
  const position = await getPosition(client, userId, guildId);
  creditService.award(client, userId, guildId, "gold_trade", { member }).catch(() => {});
  return {
    ok: true as const,
    units,
    cost,
    prices,
    holding,
    capacity: vault.capacity,
    avgCost: position.avgCost,
    balanceAfter: debit.doc?.totalCoins ?? balance - cost,
  };
}

// 自己精煉的純金等於把黃金礦賣給系統，和黃金礦共用每週打折；買來的純金不打折。
async function saleValue(client: Client, userId: string, guildId: string, units: number, refinedUnits: number, price: number) {
  const boughtValue = (units - refinedUnits) * price;
  if (refinedUnits <= 0) return { gain: boughtValue, taperNote: "" };
  const taper = await applySellTaper(client, userId, guildId, `ore_${refineRecipe().oreKey}`, refinedUnits * price);
  return { gain: boughtValue + taper.total, taperNote: taper.note };
}

// 賣出黃金：扣金庫、加錢包。
async function sell(
  client: Client,
  { userId, guildId, username, member, avatarHash, units }: TradeOpts,
) {
  const c = cfg();
  const min = c.minTradeUnits ?? 1;
  const holding = await getHolding(client, userId, guildId);
  if (units < min) return { ok: false as const, reason: "min" as const, min };
  if (holding < units) return { ok: false as const, reason: "holding" as const, holding };

  const prices = await getPrices();
  const deducted = await tryDeduct(client, userId, guildId, units);
  if (!deducted.ok) return { ok: false as const, reason: "holding" as const, holding };
  const { gain, taperNote } = await saleValue(client, userId, guildId, units, deducted.removedRefined, prices.sell);
  const credit = await grantCoins(client, {
    userId,
    guildId,
    username,
    avatarHash,
    amount: gain,
    source: "gold_sell",
    member,
    meta: { units, unitPrice: prices.sell },
  });
  if (!credit) {
    // 回滾金庫並還原被扣掉的成本
    await addHolding(client, userId, guildId, units, deducted.removedCost / units, deducted.removedRefined);
    return { ok: false as const, reason: "credit" as const };
  }
  creditService.award(client, userId, guildId, "gold_trade", { member }).catch(() => {});
  return {
    ok: true as const,
    units,
    gain,
    taperNote,
    prices,
    holding: deducted.holding,
    avgCost: deducted.avgCost,
    costRemoved: deducted.removedCost,
    pnl: gain - deducted.removedCost,
    balanceAfter: credit.doc?.totalCoins,
  };
}

// 超出容量的強制折現（寬限期到期）：扣金庫、按當日賣出價入錢包。
// 走 gold_overflow 記帳，與「黃金定存到期塞不下」同一個來源，玩家看得到是被折現而非賣出。
async function liquidate(
  client: Client,
  { userId, guildId, username, avatarHash, member, units, reason }: TradeOpts & { reason?: string },
) {
  if (units < 1) return { ok: false as const, reason: "min" as const };
  const deducted = await tryDeduct(client, userId, guildId, units);
  if (!deducted.ok) return { ok: false as const, reason: "holding" as const };

  const prices = await getPrices();
  const { gain } = await saleValue(client, userId, guildId, units, deducted.removedRefined, prices.sell);
  const credit = await grantCoins(client, {
    userId,
    guildId,
    username,
    avatarHash,
    amount: gain,
    source: "gold_overflow",
    member,
    meta: { units, unitPrice: prices.sell, reason },
  });
  if (!credit) {
    await addHolding(client, userId, guildId, units, deducted.removedCost / units, deducted.removedRefined);
    return { ok: false as const, reason: "credit" as const };
  }
  return {
    ok: true as const,
    units,
    gain,
    prices,
    holding: deducted.holding,
    pnl: gain - deducted.removedCost,
  };
}

function refineRecipe() {
  const c = cfg().refine || {};
  return {
    enabled: !!c.enabled,
    oreKey: c.oreKey || "gold",
    orePerUnit: c.orePerUnit ?? 5,
    coalKey: c.coalKey || "coal",
    coalPerUnit: c.coalPerUnit ?? 0,
    maxBatch: c.maxBatch ?? 100,
  };
}

// 精煉：用黃金礦 + 煤炭（燃料）煉出 units 克純金存進金庫（不動錢包）。
// units = 要煉出的克數；每克消耗 orePerUnit 黃金礦 + coalPerUnit 煤炭。
async function refine(
  client: Client,
  {
    userId,
    guildId,
    member,
    units,
  }: { userId: string; guildId: string; member?: GuildMember | null; units: number },
) {
  const r = refineRecipe();
  if (!r.enabled) return { ok: false as const, reason: "disabled" as const };
  if (units < 1) return { ok: false as const, reason: "min" as const };
  if (units > r.maxBatch) return { ok: false as const, reason: "max" as const, maxBatch: r.maxBatch };
  const col = client.miningProfilesCollection;
  if (!col) return { ok: false as const, reason: "no_mining" as const };

  const vault = await getVaultStatus(client, userId, guildId, member);
  if (units > vault.free) return { ok: false as const, reason: "capacity" as const, vault };

  const needOre = units * r.orePerUnit;
  const needCoal = units * r.coalPerUnit;
  const owned = await col.findOne({ userId, guildId }).catch(() => null);
  const haveOre = owned?.backpack?.[r.oreKey] || 0;
  const haveCoal = owned?.backpack?.[r.coalKey] || 0;
  if (haveOre < needOre) {
    return { ok: false as const, reason: "ore" as const, haveOre, needOre, r };
  }
  if (r.coalPerUnit > 0 && haveCoal < needCoal) {
    return { ok: false as const, reason: "coal" as const, haveCoal, needCoal, r };
  }

  const filter: Record<string, unknown> = {
    userId,
    guildId,
    [`backpack.${r.oreKey}`]: { $gte: needOre },
  };
  const dec: Record<string, number> = { [`backpack.${r.oreKey}`]: -needOre };
  if (r.coalPerUnit > 0) {
    filter[`backpack.${r.coalKey}`] = { $gte: needCoal };
    dec[`backpack.${r.coalKey}`] = -needCoal;
  }
  const upd = await col.updateOne(filter, { $inc: dec });
  if (!upd.modifiedCount) return { ok: false as const, reason: "ore" as const, haveOre, needOre, r };

  // 精煉入庫的成本以當日現貨價計（原料換算的公允市值），使平均成本貼近市場。
  const holding = await addHolding(client, userId, guildId, units, spotPrice(), units);
  return { ok: true as const, units, needOre, needCoal, r, holding, capacity: vault.capacity };
}

// ── 黃金定存 ────────────────────────────────────────────────────────────────
function termCfg(): NonNullable<GoldConfig["term"]> {
  return cfg().term || {};
}

function findTerm(days: number): GoldTerm | null {
  return (termCfg().terms || []).find((t) => t.days === days) || null;
}

async function openTerm(
  client: Client,
  {
    userId,
    guildId,
    member,
    units,
    days,
  }: { userId: string; guildId: string; member?: GuildMember | null; units: number; days: number },
) {
  const tc = termCfg();
  if (!tc.enabled) return { ok: false as const, reason: "disabled" as const };
  const minUnits = tc.minUnits ?? 1;
  if (units < minUnits) return { ok: false as const, reason: "min" as const, minUnits };
  const term = findTerm(days);
  if (!term) return { ok: false as const, reason: "term" as const };
  const interestUnits = Math.floor(units * term.rate);
  if (interestUnits < 1) {
    return { ok: false as const, reason: "no_interest" as const, minUnits: Math.ceil(1 / term.rate), days };
  }

  const maxActive = tc.maxActivePerUser ?? 5;
  const active = await client.goldDepositsCollection.countDocuments({ userId, guildId, status: "active" });
  if (active >= maxActive) return { ok: false as const, reason: "slots" as const, maxActive, active };

  const holding = await getHolding(client, userId, guildId);
  if (holding < units) return { ok: false as const, reason: "holding" as const, holding };

  const deducted = await tryDeduct(client, userId, guildId, units);
  if (!deducted.ok) return { ok: false as const, reason: "holding" as const, holding };
  const depositId = `gld_${crypto.randomBytes(4).toString("hex")}`;
  const now = new Date();
  const maturesAt = new Date(now.getTime() + days * 86400000);
  await client.goldDepositsCollection.insertOne({
    depositId,
    userId,
    guildId,
    units,
    days,
    rate: term.rate,
    interestUnits,
    costBasis: deducted.removedCost, // 鎖倉時帶走的成本，領回時原樣還原
    refinedUnits: deducted.removedRefined,
    status: "active",
    createdAt: now,
    maturesAt,
  });
  return { ok: true as const, depositId, units, days, rate: term.rate, interestUnits, maturesAt };
}

async function listTerms(client: Client, userId: string, guildId: string) {
  return client.goldDepositsCollection
    .find({ userId, guildId, status: "active" })
    .sort({ maturesAt: 1 })
    .toArray();
}

async function claimTerm(
  client: Client,
  {
    userId,
    guildId,
    username,
    avatarHash,
    member,
    depositId,
  }: {
    userId: string;
    guildId: string;
    username?: string;
    avatarHash?: string | null;
    member?: GuildMember | null;
    depositId: string;
  },
) {
  const block = await loanService.repaymentBlock(client, userId, guildId);
  if (block) return { ok: false as const, reason: "loan_frozen" as const, block };

  const doc = await client.goldDepositsCollection.findOne({ depositId, userId, guildId });
  if (!doc) return { ok: false as const, reason: "notfound" as const };
  if (doc.status !== "active") return { ok: false as const, reason: "claimed" as const };

  const now = new Date();
  const matured = new Date(doc.maturesAt).getTime() <= now.getTime();
  let payoutUnits: number;
  let penaltyUnits = 0;
  if (matured) {
    payoutUnits = doc.units + doc.interestUnits;
  } else {
    const penaltyRate = termCfg().earlyWithdrawPenaltyRate ?? 0.15;
    penaltyUnits = Math.floor(doc.units * penaltyRate);
    payoutUnits = Math.max(0, doc.units - penaltyUnits);
  }

  const upd = await client.goldDepositsCollection.findOneAndUpdate(
    { depositId, userId, guildId, status: "active" },
    { $set: { status: matured ? "claimed" : "early_claimed", claimedAt: now, payoutUnits, penaltyUnits } },
    { returnDocument: "after" },
  );
  // 同上：沒命中（另一個請求已經領走）時 mongodb v6 回 null，
  // 舊寫法 `upd.value || upd` 會先對 null 取屬性而拋 TypeError，
  // 剛好就是這一行想處理的並發情境。
  if (!upd) return { ok: false as const, reason: "race" as const };

  // 還原鎖倉時帶走的成本：到期＝本金成本原樣（利息為免費金，稀釋均價）；
  // 提前解約＝按實領比例還原成本。
  const origCost = doc.costBasis || 0;
  let restoreUnitCost = 0;
  if (payoutUnits > 0) {
    restoreUnitCost = matured ? origCost / payoutUnits : doc.units > 0 ? origCost / doc.units : 0;
  }

  // 鎖倉解除後才算容量（這筆的克數已不佔用）；金庫塞不下的部分按賣出價折現進錢包，
  // 錢不會憑空消失，但會回到「會被財富稅課到」的錢包，而不是繼續囤在免稅的金庫裡。
  const vault = await getVaultStatus(client, userId, guildId, member);
  const storedUnits = Math.min(payoutUnits, vault.free);
  const overflowUnits = payoutUnits - storedUnits;
  const refinedUnits = Math.min(payoutUnits, doc.refinedUnits || 0);
  const storedRefined = Math.min(storedUnits, refinedUnits);
  const holding =
    storedUnits > 0
      ? await addHolding(client, userId, guildId, storedUnits, restoreUnitCost, storedRefined)
      : vault.units;

  let overflowGain = 0;
  if (overflowUnits > 0) {
    const prices = await getPrices();
    overflowGain = (await saleValue(client, userId, guildId, overflowUnits, refinedUnits - storedRefined, prices.sell)).gain;
    await grantCoins(client, {
      userId,
      guildId,
      username,
      avatarHash,
      amount: overflowGain,
      source: "gold_overflow",
      member,
      meta: { depositId, units: overflowUnits, unitPrice: prices.sell, capacity: vault.capacity },
    });
  }

  if (matured) {
    creditService.award(client, userId, guildId, "deposit_matured", { member }).catch(() => {});
  }
  return {
    ok: true as const,
    matured,
    payoutUnits,
    penaltyUnits,
    holding,
    storedUnits,
    overflowUnits,
    overflowGain,
    capacity: vault.capacity,
    units: doc.units,
    interestUnits: doc.interestUnits,
  };
}

export {
  cfg,
  vaultCfg,
  termCfg,
  findTerm,
  spotPrice,
  quoteFor,
  getPrices,
  getHolding,
  getPosition,
  getCapacity,
  maxCapacity,
  getLockedUnits,
  getVaultStatus,
  addHolding,
  liquidate,
  refineRecipe,
  buy,
  sell,
  refine,
  openTerm,
  listTerms,
  claimTerm,
};
