import type { Client } from "discord.js";
import { mining, dungeon } from "../../config";
import type { ShopItem } from "./catalog";
import type { MiningProfileDoc } from "../../types/db";

// 背包擴充的計價與門檻：三袋共用 backpack_bonus_slots，所以容量只有一條軸。
// flatUntilSlots 以下維持原本的固定單價；之上每跨 bandSlots 一段，單價 ×bandPriceMultiplier。
// maxSlots 是硬上限，買不過去。

/** 一道擴充門檻的要求。四項都選填，同一道可同時要求多項。 */
interface GateRequirement {
  level?: number;
  mineCount?: number;
  legendaryFragments?: number;
  /** dungeon.themes 的 id；要求該主題已解鎖（max_floor > 0） */
  dungeonTheme?: string;
}

interface Gate {
  /** 容量超過這個格數就要過這道門檻 */
  aboveSlots: number;
  require?: GateRequirement;
}

interface Band {
  fromSlots: number;
  bandSlots?: number;
  priceMultiplier?: number;
}

interface BackpackExpansionConfig {
  maxSlots?: number;
  flatUntilSlots?: number;
  bands?: Band[];
  gates?: Gate[];
}

// JSON 推論出來是逐條的 literal union，在這裡 cast 一次。
function cfg(): BackpackExpansionConfig {
  return (mining?.backpackExpansion || {}) as unknown as BackpackExpansionConfig;
}

export function baseSlots(): number {
  return mining?.backpackBaseSlots ?? 100;
}

export function maxSlots(): number {
  return cfg().maxSlots ?? Infinity;
}

// 與 miningProfile 的容量讀取一致：超出上限的舊帳號一律以上限計，
// 所以他們一進商店就是「已達上限」，不會再賣給他們格數。
export function capacityOf(profile: MiningProfileDoc | null | undefined): number {
  return Math.min(maxSlots(), baseSlots() + (profile?.backpack_bonus_slots || 0));
}

// 目前容量下，下一筆擴充（一筆 = payload.slots 格）要多少錢。
// bands 由低到高分段，各段有自己的漲幅；後段從前段結束的價位接著往上乘。
export function chunkPrice(capacity: number, basePrice: number): number {
  const { flatUntilSlots, bands = [] } = cfg();
  if (!((flatUntilSlots ?? 0) > 0) || capacity < flatUntilSlots!) return basePrice;

  let price = basePrice;
  for (let i = 0; i < bands.length; i++) {
    const seg = bands[i];
    if (capacity <= seg.fromSlots) break;
    const segEnd = bands[i + 1]?.fromSlots ?? Infinity;
    const upto = Math.min(capacity, segEnd);
    const steps = Math.floor((upto - seg.fromSlots) / (seg.bandSlots || 500));
    price *= Math.pow(seg.priceMultiplier || 1, steps);
  }
  return Math.round(price);
}

export interface BackpackQuote {
  /** 實際可買的筆數（撞上限會比要求的少） */
  chunks: number;
  totalPrice: number;
  slotsPerChunk: number;
  slotsGained: number;
  capacityBefore: number;
  capacityAfter: number;
  atCap: boolean;
  /** 已達上限時為 null */
  nextPrice: number | null;
}

// 從目前容量起算，買 chunks 筆的總價與實際可買筆數（撞到上限就截斷）。
export function quote(
  profile: MiningProfileDoc | null | undefined,
  chunks: number,
  item: ShopItem | null | undefined,
): BackpackQuote {
  const slotsPerChunk = item?.payload?.slots || 5;
  const basePrice = item?.price || 0;
  const cap = maxSlots();
  let capacity = capacityOf(profile);
  let bought = 0;
  let totalPrice = 0;
  for (let i = 0; i < chunks && capacity < cap; i++) {
    totalPrice += chunkPrice(capacity, basePrice);
    capacity = Math.min(cap, capacity + slotsPerChunk);
    bought++;
  }
  return {
    chunks: bought,
    totalPrice,
    slotsPerChunk,
    slotsGained: capacity - capacityOf(profile),
    capacityBefore: capacityOf(profile),
    capacityAfter: capacity,
    atCap: capacityOf(profile) >= cap,
    nextPrice: capacity < cap ? chunkPrice(capacity, basePrice) : null,
  };
}

// 從 fromCapacity 擴充到 toCapacity 總共要花多少（用同一條價格曲線反推）。
// 上限下修時用來計算該退還多少金幣。
export function costBetween(
  fromCapacity: number,
  toCapacity: number,
  basePrice: number,
  slotsPerChunk = 5,
): number {
  let total = 0;
  for (let cap = fromCapacity; cap < toCapacity; cap += slotsPerChunk) {
    total += chunkPrice(cap, basePrice);
  }
  return total;
}

// 這次購買會跨過的門檻（已經在目前容量之下的不追溯）。
export function gatesCrossed(capacityBefore: number, capacityAfter: number): Gate[] {
  return (cfg().gates || []).filter(
    (g) => g.aboveSlots >= capacityBefore && g.aboveSlots < capacityAfter,
  );
}

// 多道門檻合併：同一項要求取最嚴格的。
function mergeRequirements(gates: Gate[]): GateRequirement {
  const merged: GateRequirement = {};
  for (const g of gates) {
    for (const [key, value] of Object.entries(g.require || {})) {
      if (key === "dungeonTheme") {
        merged.dungeonTheme = value as string;
      } else {
        const k = key as "level" | "mineCount" | "legendaryFragments";
        if (!((merged[k] ?? -Infinity) >= (value as number))) {
          merged[k] = value as number;
        }
      }
    }
  }
  return merged;
}

function themeName(themeId: string): string {
  const t = (dungeon?.themes || []).find((x) => x.id === themeId);
  return t ? `${t.emoji || ""}${t.name}`.trim() : themeId;
}

/** 未達標的一項門檻：label / need / have 都已經是可直接印給玩家看的中文。 */
export interface MissingRequirement {
  label: string;
  need: string;
  have: string;
}

export interface RequirementCheck {
  ok: boolean;
  missing: MissingRequirement[];
  /** 有門檻要過時才帶；gates 為空時不需要 */
  requirements?: GateRequirement;
}

// 逐項比對門檻，回傳未達標的中文說明（含目前進度）。
export async function checkRequirements(
  client: Client,
  {
    userId,
    guildId,
    profile,
    capacityBefore,
    capacityAfter,
    level: knownLevel,
  }: {
    userId: string;
    guildId: string;
    profile: MiningProfileDoc | null | undefined;
    capacityBefore: number;
    capacityAfter: number;
    level?: number;
  },
): Promise<RequirementCheck> {
  const gates = gatesCrossed(capacityBefore, capacityAfter);
  if (gates.length === 0) return { ok: true, missing: [] };

  const req = mergeRequirements(gates);
  const missing: MissingRequirement[] = [];

  if ((req.level ?? 0) > 0) {
    const { getPlayerLevel } = require("../mining/dungeonService") as typeof import("../mining/dungeonService");
    const level =
      typeof knownLevel === "number" ? knownLevel : await getPlayerLevel(client, userId, guildId);
    if (level < req.level!) {
      missing.push({ label: "等級", need: `Lv.${req.level}`, have: `Lv.${level}` });
    }
  }
  if ((req.mineCount ?? 0) > 0) {
    const have = profile?.mine_count_total || 0;
    if (have < req.mineCount!) {
      missing.push({
        label: "累計挖礦次數",
        need: `${req.mineCount!.toLocaleString()} 次`,
        have: `${have.toLocaleString()} 次`,
      });
    }
  }
  if ((req.legendaryFragments ?? 0) > 0) {
    const have = profile?.legendary_fragments || 0;
    if (have < req.legendaryFragments!) {
      missing.push({
        label: "✨ 傳說素材碎片",
        need: `${req.legendaryFragments} 個`,
        have: `${have} 個`,
      });
    }
  }
  if (req.dungeonTheme) {
    const unlocked = ((profile?.floor_unlocks as Record<string, { max_floor?: number } | undefined>)?.[req.dungeonTheme]?.max_floor || 0) > 0;
    if (!unlocked) {
      missing.push({
        label: `地下城「${themeName(req.dungeonTheme)}」`,
        need: "已解鎖",
        have: "尚未解鎖",
      });
    }
  }

  return { ok: missing.length === 0, missing, requirements: req };
}

// 這次最多能買幾筆：先撞硬上限，再撞最近一道未達成的門檻。
export async function maxChunksNow(
  client: Client,
  {
    userId,
    guildId,
    profile,
    item,
  }: {
    userId: string;
    guildId: string;
    profile: MiningProfileDoc | null | undefined;
    item: ShopItem | null | undefined;
  },
): Promise<number> {
  const slotsPerChunk = item?.payload?.slots || 5;
  const capacity = capacityOf(profile);
  const roomChunks = Math.floor((maxSlots() - capacity) / slotsPerChunk);
  if (roomChunks <= 0) return 0;

  const gates = (cfg().gates || [])
    .filter((g) => g.aboveSlots >= capacity)
    .sort((a, b) => a.aboveSlots - b.aboveSlots);
  if (gates.length === 0) return roomChunks;

  // 等級只查一次，否則每道門檻都會打一次 DB。
  const { getPlayerLevel } = require("../mining/dungeonService") as typeof import("../mining/dungeonService");
  const level = await getPlayerLevel(client, userId, guildId);

  for (const gate of gates) {
    const check = await checkRequirements(client, {
      userId,
      guildId,
      profile,
      capacityBefore: capacity,
      capacityAfter: gate.aboveSlots + 1,
      level,
    });
    if (!check.ok) {
      return Math.max(0, Math.floor((gate.aboveSlots - capacity) / slotsPerChunk));
    }
  }
  return roomChunks;
}

export type BackpackErrorKind = "backpack_cap" | "backpack_gate";

/** 被擋下的明細。兩支由 errorKind 決定，呼叫端用 `"missing" in detail` 窄化
 *  （兩支的欄位完全不重疊，所以 `in` 就夠）。 */
export type BackpackBlockDetail =
  | { capacity: number; max: number }
  | (BackpackQuote & { missing: MissingRequirement[] });

export type BackpackBlock =
  | {
      errorKind: "backpack_cap";
      error: string;
      detail: { capacity: number; max: number };
      quote: BackpackQuote;
    }
  | {
      errorKind: "backpack_gate";
      error: string;
      detail: BackpackQuote & { missing: MissingRequirement[] };
      quote: BackpackQuote;
    };

// 這次擴充是否被擋下。回傳 null 表示可以買；否則給出 errorKind + 差距明細。
// 扣款路徑（buyItem）與顯示路徑（商店按鈕）共用這支，避免兩邊判斷不一致。
export async function describeBlock(
  client: Client,
  {
    userId,
    guildId,
    profile,
    item,
    chunks = 1,
  }: {
    userId: string;
    guildId: string;
    profile: MiningProfileDoc | null | undefined;
    item: ShopItem | null | undefined;
    chunks?: number;
  },
): Promise<BackpackBlock | null> {
  const q = quote(profile, chunks, item);
  if (q.atCap) {
    return {
      errorKind: "backpack_cap",
      error: `背包容量已達上限 ${maxSlots().toLocaleString()} 格，無法再擴充。`,
      detail: { capacity: q.capacityBefore, max: maxSlots() },
      quote: q,
    };
  }
  const check = await checkRequirements(client, {
    userId,
    guildId,
    profile,
    capacityBefore: q.capacityBefore,
    capacityAfter: q.capacityAfter,
  });
  if (!check.ok) {
    return {
      errorKind: "backpack_gate",
      error: `擴充到 ${q.capacityAfter.toLocaleString()} 格的條件尚未達成：${check.missing
        .map((m) => `${m.label} 需要 ${m.need}（目前 ${m.have}）`)
        .join("、")}`,
      detail: { ...q, missing: check.missing },
      quote: q,
    };
  }
  return null;
}
