import "colors";
import type { Client } from "discord.js";
import { mining } from "../../config";
import { getOrCreate, backpackCapacity, backpackUsed, ORE_KEYS } from "./miningProfile";
import { weightedRandom } from "./weightedRandom";
import grantActivityXp = require("../leveling/grantActivityXp");
import * as serverFlags from "../serverFlags";
import * as bus from "../eventBus";
import type { OreDef } from "./dropTable";
import type { MiningProfile } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";

const UNLOCK_FLAG = "deep_vein_unlocked";

interface DeepVeinConfig {
  enabled?: boolean;
  staminaMax?: number;
  staminaRegenMs?: number;
  staminaCost?: number;
  unlockLevel?: number;
  dropTable?: Record<string, number>;
}

const cfg = (): DeepVeinConfig => mining.deepVein || {};
export const isEnabled = (): boolean => !!cfg().enabled;

// 深層礦脈用自己的體力池，與地下城互不干擾。回復採和地下城相同的惰性換算
// （不排程、用到時才依經過時間補；滿了把 updated_at 設 0 停錶），但
// dungeonService.resolveStamina 的欄位名是寫死的，沒辦法直接套用另一組欄位。
export const STAMINA_FIELD = "deep_stamina";
export const STAMINA_AT_FIELD = "deep_stamina_updated_at";

export function staminaMax(): number {
  return cfg().staminaMax ?? 10;
}

export interface DeepStaminaState {
  stamina: number;
  max: number;
  nextRegenAt: number | null;
  regened?: number;
}

export function resolveDeepStamina(
  profile: Partial<MiningProfile> | null | undefined,
): DeepStaminaState {
  const max = staminaMax();
  const regenMs = cfg().staminaRegenMs ?? 10800000;
  const cur = profile?.[STAMINA_FIELD];
  const updatedAt = profile?.[STAMINA_AT_FIELD] || 0;

  if (typeof cur !== "number") return { stamina: max, max, nextRegenAt: null };
  if (cur >= max) return { stamina: max, max, nextRegenAt: null };
  if (!updatedAt) return { stamina: cur, max, nextRegenAt: null };

  const elapsed = Date.now() - updatedAt;
  const regened = Math.floor(elapsed / regenMs);
  const stamina = Math.min(max, cur + Math.max(0, regened));
  const nextRegenAt =
    stamina >= max ? null : updatedAt + (regened + 1) * regenMs;
  return { stamina, max, nextRegenAt, regened: Math.max(0, regened) };
}

// 深層礦脈的產出量：刻意不吃 mining_qty_bonus。
// 鑽石鎬 +1 與公會 Lv2 +1 是為舊礦坑的機率表平衡設計的，帶進來會讓每種產出
// 都 ×3，鑽石通膨最嚴重。這裡只認礦石自身的 minQty/maxQty。
// luckPct（魔晶熬煮宴的 deep_mining_luck_pct）只放大稀有礦的權重，
// 比照舊礦坑 dropTable 的 luckFactor 做法，不是全表等比放大。
const DEEP_LUCK_FACTOR: Record<string, number> = {
  magic_crystal: 1,
  diamond: 2,
  gold: 1.5,
  iron: 0,
};

export function rollDeep(luckPct = 0): { ore: string; qty: number } | null {
  const base = cfg().dropTable || {};
  const luck = (Number(luckPct) || 0) / 100;
  const table = luck > 0
    ? Object.fromEntries(
        Object.entries(base).map(([k, w]) => [k, w * (1 + luck * (DEEP_LUCK_FACTOR[k] ?? 0))]),
      )
    : base;
  const ore = weightedRandom(table);
  if (!ore) return null;
  const def: Partial<OreDef> = (mining.ores as Record<string, OreDef>)[ore] || {};
  const min = def.minQty ?? 1;
  const max = def.maxQty ?? min;
  return { ore, qty: Math.floor(Math.random() * (max - min + 1)) + min };
}

// 全服是否已解鎖（主線活動達標後寫入的永久旗標，不是會過期的 buff）
export const isUnlocked = (client: Client, guildId: string): Promise<boolean> =>
  serverFlags.isSet(client, guildId, UNLOCK_FLAG);
export const unlock = (client: Client, guildId: string): Promise<unknown> =>
  serverFlags.set(client, guildId, UNLOCK_FLAG);

export type DeepMineResult =
  | {
      ok: true;
      ore: string;
      qty: number;
      oreDef: Partial<OreDef>;
      stamina: number;
      staminaMax: number;
      nextRegenAt: number | null;
      xpGained: unknown;
      deepLuck: number;
      backpackUsed: number;
      backpackCap: number;
    }
  | { ok: false; reason: "disabled" | "locked_server" | "no_drop" }
  | { ok: false; reason: "locked_level"; need: number; have: number }
  | { ok: false; reason: "no_stamina"; stamina: number; max: number; nextRegenAt: number | null }
  | { ok: false; reason: "backpack_full"; used: number; cap: number };

export async function deepMine(
  client: Client,
  {
    userId,
    guildId,
    member,
    username,
  }: { userId: string; guildId: string; member?: MemberLike; username?: string },
): Promise<DeepMineResult> {
  if (!isEnabled() || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }
  if (!(await isUnlocked(client, guildId))) {
    return { ok: false as const, reason: "locked_server" as const };
  }
  const needLevel = cfg().unlockLevel ?? 30;
  const userLevel = await client.userLevelsCollection
    ?.findOne({ userId, guildId })
    .catch(() => null);
  const level = userLevel?.level ?? 0;
  if (level < needLevel) {
    return { ok: false as const, reason: "locked_level" as const, need: needLevel, have: level };
  }

  const profile = await getOrCreate(client, userId, guildId);
  const { stamina, max, nextRegenAt } = resolveDeepStamina(profile);
  const cost = cfg().staminaCost ?? 1;
  if (stamina < cost) {
    return { ok: false as const, reason: "no_stamina" as const, stamina, max, nextRegenAt };
  }

  const cap = backpackCapacity(profile, mining);
  const used = backpackUsed(profile);
  if (used >= cap) return { ok: false as const, reason: "backpack_full" as const, used, cap };

  // 這支 require 刻意留在函式裡：buff/buffResolver 在模組載入時就會拉進
  // dungeonService 與 miningProfile，改成頂層 import 會把載入順序綁死。
  const buffResolver = require("../buff/buffResolver") as typeof import("../buff/buffResolver");
  const gc = await buffResolver
    .getGuildClubBuffs(client, userId, guildId)
    .catch(() => ({ buffsByType: {} as Record<string, number> }));
  const deepLuck = gc?.buffsByType?.deep_mining_luck_pct || 0;
  const drop = rollDeep(deepLuck);
  if (!drop) return { ok: false as const, reason: "no_drop" as const };
  const qty = Math.min(drop.qty, Math.max(0, cap - used));

  const after = stamina - cost;
  const inc = {
    deep_mine_count_total: 1,
    [`backpack.${drop.ore}`]: qty,
    [`lifetime_ore.${drop.ore}`]: qty,
  };
  // 體力未滿才需要計時；滿的時候 updated_at 設 0 代表「停錶」
  const set = {
    [STAMINA_FIELD]: after,
    [STAMINA_AT_FIELD]: after >= max ? 0 : Date.now(),
    updatedAt: new Date(),
  };

  await client.miningProfilesCollection.updateOne({ userId, guildId }, { $inc: inc, $set: set });

  const xpGained = await grantActivityXp(client, "mine", {
    userId, guildId, username, member, meta: { ore: drop.ore, deep: true },
  });

  bus.emit("item.gained", {
    userId, guildId, itemType: "ore", itemId: drop.ore, qty, source: "deep_mine",
  });

  return {
    ok: true as const,
    ore: drop.ore,
    qty,
    oreDef: (mining.ores as Record<string, OreDef>)[drop.ore] || {},
    stamina: after,
    staminaMax: max,
    nextRegenAt: after >= max ? null : Date.now() + (cfg().staminaRegenMs ?? 10800000),
    xpGained,
    deepLuck,
    backpackUsed: used + (ORE_KEYS.includes(drop.ore) ? qty : 0),
    backpackCap: cap,
  };
}
