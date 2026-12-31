import { DateTime } from "luxon";
import type { Client } from "discord.js";
import { fishing, craft } from "../../config";
import {
  getOrCreate,
  fishBagCapacity,
  fishBagUsed,
  isBatchPassActive,
} from "../mining/miningProfile";
import { isBagLimitEnforced } from "../mining/bagStatus";
import { effectiveMaxOf, equipMaxPct } from "../mining/equipDurability";
import { weightedRandom } from "../mining/weightedRandom";
import * as freeActions from "../mining/freeActions";
import {
  getFoodFishBonus,
  consumeFishFortuneUse,
  formatFoodBuffLines,
} from "./cookService";
import grantCoins = require("../economy/grantCoins");
import grantActivityXp = require("../leveling/grantActivityXp");
import * as eventEngine from "../event/eventEngine";
import * as bus from "../eventBus";
import * as buffResolver from "../buff/buffResolver";
import * as worldEventBuffs from "../worldEvent/worldEventBuffs";
import type { FishLog, MiningProfile } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";
import logger = require("../../utils/logger");

/** config/fishing.json 的 fish[] / 活動限定魚（eventEngine.resolveFishDef 也回這個形狀） */
interface FishDef {
  name?: string;
  /** 活動限定魚（eventEngine.resolveFishDef 來的 def 才有） */
  event?: boolean;
  emoji?: string;
  rarity?: string;
  price?: number;
  rareFactor?: number;
}

/** config/fishing.json 的 locations[] */
interface LocationDef {
  name?: string;
  emoji?: string;
  unlockLevel?: number;
  requireDungeonClears?: number;
}

/** config/fishing.json 的 rods[] */
interface RodDef {
  name?: string;
  emoji?: string;
  successBonus?: number;
  rareBonus?: number;
  cdReductionMs?: number;
  qtyBonus?: number;
  bonusChance?: number;
  durability?: number;
}

/** config/fishing.json 的 nonFishCatch.junk[] / treasure[]（垃圾只有 coins、寶物兩者皆可能） */
interface NonFishDef {
  name: string;
  emoji: string;
  weight?: number;
  /** [min, max] 金幣區間 */
  coins?: number[];
  material?: { field: string; qty?: number };
  flavor?: string;
}
type NonFishCatch = NonFishDef & { category: "treasure" | "junk" };

/** config/fishing.json 的 rareItemDrops[location][] */
interface RareDropDef {
  item?: string;
  field: string;
  chance?: number;
  name?: string;
  emoji?: string;
}

/** profile 的 $set / $inc 累積物件（欄位多為動態路徑，如 fish_bag.<key>） */
type ProfileSet = Record<string, unknown>;
type ProfileInc = Record<string, number>;

const locationsCfg = (): Record<string, LocationDef> =>
  (fishing?.locations || {}) as unknown as Record<string, LocationDef>;
const fishDefs = (): Record<string, FishDef> =>
  (fishing?.fish || {}) as unknown as Record<string, FishDef>;
const rareItemDropsCfg = (): Record<string, RareDropDef[]> =>
  (fishing?.rareItemDrops || {}) as unknown as Record<string, RareDropDef[]>;

// 依 rareBonus 調整後的掉落權重：weight * (1 + rareBonus * rareFactor)。
// 比照挖礦的 dropTable.adjustedWeights，讓更好的釣竿 / 海鮮拼盤偏向稀有魚。
// defLookup：由呼叫端提供 key → def 的解析（含限時活動限定魚），預設查基礎魚。
function adjustedFishWeights(
  locWeights: Record<string, number> | null | undefined,
  rareBonus = 0,
  defLookup?: (key: string) => FishDef | null | undefined,
): Record<string, number> {
  const lookup = defLookup || ((key: string) => fishDefs()[key]);
  const weights: Record<string, number> = {};
  for (const [key, base] of Object.entries(locWeights || {})) {
    const factor = lookup(key)?.rareFactor || 0;
    weights[key] = base * (1 + rareBonus * factor);
  }
  return weights;
}

// 成功上鉤時，依機率改抽到「非魚的東西」（垃圾 / 寶物）。
// 釣竿 rareBonus 越高 → 寶物比例越高、垃圾越少。回傳選中的項目（含 category），或 null 表示照常釣魚。
export function rollNonFish(rodDef: RodDef): NonFishCatch | null {
  const cfg = fishing?.nonFishCatch;
  if (!cfg || !(cfg.chance > 0)) return null;
  if (Math.random() >= cfg.chance) return null;

  const treasureChance =
    (cfg.treasureBase || 0) + (rodDef.rareBonus || 0) * (cfg.treasureRodFactor || 0);
  const isTreasure = Math.random() < treasureChance;
  const pool = (isTreasure ? cfg.treasure : cfg.junk) as unknown as NonFishDef[];
  if (!Array.isArray(pool) || pool.length === 0) return null;

  const weights: Record<string, number> = {};
  pool.forEach((it, i) => {
    weights[i] = it.weight || 1;
  });
  const item = pool[Number(weightedRandom(weights))];
  if (!item) return null;
  return { ...item, category: isTreasure ? "treasure" : "junk" };
}

// 上鉤機率。批次共用的 gc 由呼叫端傳入，避免重查公會。
export function fishSuccessRate({
  rodDef,
  foodSuccess,
  netActive,
  gc,
  guildId,
}: {
  rodDef: RodDef;
  foodSuccess: number | undefined;
  netActive: boolean;
  gc: buffResolver.GuildClubBuffs;
  guildId: string;
}): number {
  const netBonus = netActive ? craft?.fishingNet?.successBonus ?? 0.1 : 0;
  // 世界事件「漁港補給」buff：整數百分比 → 小數
  const worldFishSuccess =
    (worldEventBuffs.getCachedBuffs(guildId).fishing_success_rate_pct || 0) / 100;
  // 公會漁港 Lv3 與宴會的 fishing_success_rate_pct
  const guildFishSuccess = (gc.buffsByType.fishing_success_rate_pct || 0) / 100;
  // 限時活動「魚汛」上鉤加成（如夏日魚汛祭 +12%）
  const eventFishSuccess = eventEngine.getFishingSuccessBonus();
  return Math.min(
    fishing.successCap ?? 0.95,
    (fishing.baseSuccessRate ?? 0.6) +
      (rodDef.successBonus || 0) +
      (foodSuccess || 0) +
      netBonus +
      worldFishSuccess +
      guildFishSuccess +
      eventFishSuccess,
  );
}

// 抽一次上鉤的魚與數量。釣魚指令與逼逼鎮出勤共用這一份。
export function rollFishCatch(location: string, rodDef: RodDef, rareBonus: number) {
  const weights = adjustedFishWeights(
    eventEngine.getEffectiveFishWeights(location),
    rareBonus,
    (key) => eventEngine.resolveFishDef(key),
  );
  const fishKey = weightedRandom(weights);
  if (!fishKey) return null;

  const fishDef: FishDef = eventEngine.resolveFishDef(fishKey) || fishDefs()[fishKey] || {};
  let qty = 1 + (rodDef.qtyBonus || 0);
  // 豐收：依釣竿 bonusChance 機率多釣一條（比照鎬子的數量加成手感）
  let bumperCatch = false;
  if ((rodDef.bonusChance || 0) > 0 && Math.random() < rodDef.bonusChance!) {
    qty += 1;
    bumperCatch = true;
  }
  return { fishKey, fishDef, qty, bumperCatch };
}

// 釣魚核心服務。CD 與魚袋存於 MiningProfiles，與挖礦系統共用玩家文件。
// 回傳結果物件交由指令層呈現。

export async function getFishingProfile(
  client: Client,
  userId: string,
  guildId: string,
): Promise<MiningProfile> {
  return getOrCreate(client, userId, guildId);
}

// 取得某地點的解鎖需求說明文字（供錯誤訊息使用）
export function locationUnlockDesc(locKey: string): string {
  const loc = locationsCfg()[locKey];
  if (!loc) return locKey;
  const parts: string[] = [];
  if ((loc.unlockLevel || 0) > 0) parts.push(`等級 ${loc.unlockLevel}`);
  if ((loc.requireDungeonClears || 0) > 0)
    parts.push(`地下城通關 ${loc.requireDungeonClears} 次`);
  return parts.join(" + ") || "預設解鎖";
}

// 釣竿有效耐久上限：DB 只存原始 base，鐵匠鋪加成讀取時才換算。
const effectiveRodMax = (
  client: Client,
  userId: string,
  guildId: string,
  profile: MiningProfile,
) => equipMaxPct(client, userId, guildId).then((pct) => effectiveMaxOf(profile, "rod", pct));

/** 連續釣魚專用的批次共用狀態（單次釣魚不傳） */
interface FishBatchCtx {
  gc?: buffResolver.GuildClubBuffs | null;
  logSink?: FishLog[];
  deferXp?: boolean;
  playerLevel?: number | null;
}

/** fish() 失敗時的回傳聯集 */
type FishFailure =
  | { ok: false; reason: "disabled" | "invalid_location" | "no_drop" }
  | {
      ok: false;
      reason: "cooldown";
      remainingMs: number;
      readyAt: number;
      cdTickets: number;
      cdTicketUsedToday: number;
      cdTicketDailyLimit: number;
      cdTicketReductionMs: number;
      freeFishLimit: number;
      freeFishLeft: number;
      rodKey: string;
      rodDurability: number | null;
      rodMaxDurability: number | null;
      rareBaitEnabled: boolean;
      rareBaitOwned: number;
    }
  | {
      ok: false;
      reason: "level_locked" | "dungeon_locked";
      required: number;
      current: number;
      locDesc: string;
    }
  | { ok: false; reason: "fish_bag_full"; used: number; cap: number };

/** fish() 成功時的共用欄位（釣到魚 / 非魚物 / 空竿都有） */
interface FishBaseResult {
  ok: true;
  caught: boolean;
  location: string;
  locDef: LocationDef;
  rodKey: string;
  rodDef: RodDef;
  successRate: number;
  newCooldownAt: number;
  usedFreeFish: boolean;
  freeFishLimit: number;
  freeFishLeft: number;
  fishCountTotal: number;
  droppedNetFragment: boolean;
  netActive: boolean;
  xpGained: number;
  xpBase: number;
  rareBaitEnabled: boolean;
  rareBaitOwned: number;
  foodBuffLines: string[];
  rodBroke?: boolean;
  rodDurabilityAfter?: number | null;
  rodDurabilityWarnCrossed?: "low" | "critical" | null;
  netUsesAfter?: number;
}

/** 釣到非魚物（垃圾 / 寶物）時多出來的欄位 */
interface FishNonFishExtras {
  nonFish: true;
  catchItem: NonFishCatch;
  coinsAwarded: number;
  materialReward:
    | ({ field: string; qty?: number } & { name: string; emoji: string })
    | null;
}

/** 釣到魚時多出來的欄位 */
interface FishCatchExtras {
  fish: string;
  fishDef: FishDef;
  qty: number;
  bumperCatch: boolean;
  rareDrops: RareDropDef[];
  usedRareBait: boolean;
  fishBagCap: number;
  fishBagUsed: number;
}

// nonFish 當判別子：釣到非魚物與釣到魚是兩種互斥的結果，不能寫成
// `Partial<A> & Partial<B>`（那樣 `if (result.nonFish)` 之後什麼都窄不掉，
// 呼叫端讀 fishDef / catchItem 全部是 possibly undefined）。見遷移計畫書 §11-5。
export type FishResult =
  | FishFailure
  | (FishBaseResult & { caught: false })
  | (FishBaseResult & { caught: true } & FishNonFishExtras)
  | (FishBaseResult & { caught: true; nonFish?: false } & FishCatchExtras);

// 執行一次釣魚。回傳結果物件。
// batchCtx（連續釣魚專用，單次釣魚不傳）：{ gc } 整批共用公會 buff、
// { logSink } 收集 fishLog 由批次一次寫入、{ deferXp } 只 roll 經驗、由批次匯總後一次授予。
export async function fish(
  client: Client,
  {
    userId,
    guildId,
    location = "stream",
    member,
    username,
    batchCtx = null,
  }: {
    userId: string;
    guildId: string;
    location?: string;
    member?: MemberLike;
    username?: string;
    batchCtx?: FishBatchCtx | null;
  },
): Promise<FishResult> {
  if (!fishing?.enabled) return { ok: false as const, reason: "disabled" as const };
  if (!client.miningProfilesCollection) return { ok: false as const, reason: "disabled" as const };

  const locDef = locationsCfg()[location];
  if (!locDef) return { ok: false as const, reason: "invalid_location" as const };

  const profile = await getFishingProfile(client, userId, guildId);
  const now = Date.now();
  const rareBaitOwned = profile.rare_bait || 0;
  const rareBaitAuto = profile.rare_bait_auto === true;

  // CD 檢查：冷卻中的訂閱者先吃每日免冷卻次數（免費、不動冷卻），用完才擋。
  const onCooldown = (profile.fish_cooldown_at || 0) > now;
  const free = freeActions.resolve("fish", profile, member);
  const cooldownResult = async (): Promise<FishFailure> => {
    const today = DateTime.now().setZone("Asia/Taipei").toISODate();
    const dailyLimit = fishing?.cdTicketDailyUseLimit || 0;
    const usedToday =
      profile.cd_ticket_used_date === today ? profile.cd_ticket_used_count || 0 : 0;
    return {
      ok: false as const,
      reason: "cooldown" as const,
      remainingMs: profile.fish_cooldown_at - now,
      readyAt: profile.fish_cooldown_at,
      cdTickets: profile.cd_ticket_count || 0,
      cdTicketUsedToday: usedToday,
      cdTicketDailyLimit: dailyLimit,
      cdTicketReductionMs: fishing?.cdTicketReductionMs || 0,
      freeFishLimit: free.limit,
      freeFishLeft: 0,
      rodKey: profile.fishing_rod || "bamboo",
      rodDurability: profile.rod_durability,
      rodMaxDurability: await effectiveRodMax(client, userId, guildId, profile),
      rareBaitEnabled: rareBaitAuto,
      rareBaitOwned,
    };
  };
  if (onCooldown && free.left <= 0) return cooldownResult();

  // 等級解鎖：查 UserLevels。連續釣魚整批期間等級固定（經驗延後到批次結束才授予），
  // 由批次一次讀好傳入，省去每竿重查。
  let playerLevel: number;
  if (typeof batchCtx?.playerLevel === "number") {
    playerLevel = batchCtx.playerLevel;
  } else {
    const userLevel = await client.userLevelsCollection
      ?.findOne({ userId, guildId })
      .catch(() => null);
    playerLevel = userLevel?.level ?? 0;
  }

  if (playerLevel < (locDef.unlockLevel || 0)) {
    return {
      ok: false as const,
      reason: "level_locked" as const,
      required: locDef.unlockLevel!,
      current: playerLevel,
      locDesc: locationUnlockDesc(location),
    };
  }

  // 地下城通關數解鎖（熔岩湖）
  if ((locDef.requireDungeonClears || 0) > 0) {
    const dungeonClears = profile.dungeon_count || 0;
    if (dungeonClears < locDef.requireDungeonClears!) {
      return {
        ok: false as const,
        reason: "dungeon_locked" as const,
        required: locDef.requireDungeonClears!,
        current: dungeonClears,
        locDesc: locationUnlockDesc(location),
      };
    }
  }

  // 魚袋容量：寬限期（bagLimitEnforceAt 未到）只在結果提醒、不擋；
  // 到期後魚袋滿了直接擋下（魚還在水裡、不消耗冷卻，先賣魚再來）。
  const fishCap = fishBagCapacity(profile, fishing);
  const fishUsed = fishBagUsed(profile);
  if (isBagLimitEnforced(fishing.bagLimitEnforceAt) && fishUsed >= fishCap) {
    return { ok: false as const, reason: "fish_bag_full" as const, used: fishUsed, cap: fishCap };
  }

  // 額度真正扣在這裡：解鎖、魚袋滿等前置檢查都過了才扣，避免白白吃掉一次。
  const usedFreeFish = onCooldown && (await freeActions.claim(client, userId, guildId, free));
  if (onCooldown && !usedFreeFish) return cooldownResult();

  // 通過所有前置檢查 → 這一竿必定會下（不論成敗），發放釣魚經驗。
  // 連續釣魚：只 roll 出基礎經驗，批次匯總後一次授予；單次釣魚：照常即時授予。
  let xpGained = 0;
  let xpBase = 0;
  if (batchCtx?.deferXp) {
    xpBase = grantActivityXp.roll("fish");
  } else {
    xpGained = await grantActivityXp(client, "fish", {
      userId,
      guildId,
      username,
      member,
      meta: { location },
    });
  }

  // 釣竿 + 海鮮拼盤（fish_fortune）：決定成功率與稀有度偏移
  const rods = (fishing.rods || {}) as unknown as Record<string, RodDef>;
  const rodKey = profile.fishing_rod || "bamboo";
  const rodDef: RodDef = rods[rodKey] || rods.bamboo || {};
  const foodFish = getFoodFishBonus(profile); // { success, rare }

  const netActive = (profile.fishing_net_uses || 0) > 0;
  const gc = batchCtx?.gc || (await buffResolver.getGuildClubBuffs(client, userId, guildId));
  const successRate = fishSuccessRate({ rodDef, foodSuccess: foodFish.success, netActive, gc, guildId });

  // 釣魚計次都會消耗一次 fish_fortune（不論成功失敗），手感 buff 是「次數制」
  const consumeFortune = () =>
    consumeFishFortuneUse(client, userId, guildId, profile).catch(() => {});

  // 損壞漁網碎片：每次釣魚（不論成敗）固定機率掉
  const netFragChance = craft?.fishingNet?.dropChancePerFish ?? 0;
  const droppedNetFragment = netFragChance > 0 && Math.random() < netFragChance;

  // 成功判定
  if (Math.random() >= successRate) {
    // 失敗：魚跑了，套用較短的失敗冷卻，不扣釣竿耐久；撈網不扣使用次數
    // 免冷卻次數是「無視冷卻插隊釣一竿」，原本的冷卻繼續跑，失敗也不覆寫成較短的失敗冷卻。
    const failCdAt = usedFreeFish
      ? profile.fish_cooldown_at
      : now + (fishing.failCooldownMs || 1800000);
    const failSet: ProfileSet = {
      fish_cooldown_at: failCdAt,
      last_fish_location: location,
      updatedAt: new Date(),
    };
    const failInc: ProfileInc = {};
    if (droppedNetFragment) failInc.broken_net_fragments = 1;
    const updateOps: { $set: ProfileSet; $inc?: ProfileInc } = { $set: failSet };
    if (Object.keys(failInc).length > 0) updateOps.$inc = failInc;
    await client.miningProfilesCollection.updateOne({ userId, guildId }, updateOps);
    consumeFortune();
    bus.emit("fish.done", {
      userId,
      guildId,
      caught: false,
      location,
      fishCountTotal: profile.fish_count_total || 0,
    });
    return {
      ok: true as const,
      caught: false as const,
      location,
      locDef,
      rodKey,
      rodDef,
      successRate,
      newCooldownAt: failCdAt,
      usedFreeFish,
      freeFishLimit: free.limit,
      freeFishLeft: usedFreeFish ? free.left - 1 : free.left,
      fishCountTotal: profile.fish_count_total || 0,
      droppedNetFragment,
      netActive,
      xpGained,
      xpBase,
      rareBaitEnabled: rareBaitAuto,
      rareBaitOwned,
      foodBuffLines: formatFoodBuffLines(profile, "fish"),
    };
  }

  // ── 成功上鉤 ──：先算「魚 / 非魚」共用的冷卻、耐久、漁網消耗
  // 冷卻減免（釣竿 + Twitch 訂閱 + 公會建築/等級/宴會 + 世界事件）統一走 buffResolver，與挖礦同構。
  const fishingCd = await buffResolver.getFishingResolve(client, userId, guildId, member, {
    profile,
    gc,
  });
  const newCooldownAt = usedFreeFish ? profile.fish_cooldown_at : now + fishingCd.actualCdMs;

  const inc: ProfileInc = { fish_count_total: 1 };
  if (droppedNetFragment) inc.broken_net_fragments = 1;
  if (netActive) inc.fishing_net_uses = -1;
  const set: ProfileSet = {
    fish_cooldown_at: newCooldownAt,
    last_fish_location: location,
    updatedAt: new Date(),
  };

  // 釣竿耐久：非竹竿且有耐久值才消耗；歸 0 退回竹竿（比照鎬子）
  let rodBroke = false;
  let rodDurabilityAfter: number | null = null;
  let rodDurabilityWarnCrossed: "low" | "critical" | null = null;
  const hasDurability = rodKey !== "bamboo" && typeof profile.rod_durability === "number";
  if (hasDurability) {
    const before = profile.rod_durability as number;
    rodDurabilityAfter = before - 1;
    if (rodDurabilityAfter <= 0) {
      rodBroke = true;
      rodDurabilityAfter = null;
      set.fishing_rod = "bamboo";
      set.rod_durability = null;
      set.rod_max_durability = null;
    } else {
      inc.rod_durability = -1;
      const warn = fishing?.durabilityWarn || {};
      if (
        typeof warn.critical === "number" &&
        before > warn.critical &&
        rodDurabilityAfter <= warn.critical
      ) {
        rodDurabilityWarnCrossed = "critical";
      } else if (
        typeof warn.low === "number" &&
        before > warn.low &&
        rodDurabilityAfter <= warn.low
      ) {
        rodDurabilityWarnCrossed = "low";
      }
    }
  }

  // satisfies 而不是型別標註：標註會把 caught 放寬成 boolean，判別子就沒了
  const baseResult = {
    ok: true as const,
    caught: true as const,
    location,
    locDef,
    rodKey,
    rodDef,
    successRate,
    rodBroke,
    rodDurabilityAfter,
    rodDurabilityWarnCrossed,
    newCooldownAt,
    usedFreeFish,
    freeFishLimit: free.limit,
    freeFishLeft: usedFreeFish ? free.left - 1 : free.left,
    fishCountTotal: (profile.fish_count_total || 0) + 1,
    droppedNetFragment,
    netActive,
    netUsesAfter: netActive
      ? (profile.fishing_net_uses || 0) - 1
      : profile.fishing_net_uses || 0,
    xpGained,
    xpBase,
    rareBaitEnabled: rareBaitAuto,
    rareBaitOwned,
    foodBuffLines: formatFoodBuffLines(profile, "fish"),
  } satisfies FishBaseResult;

  // ── 釣到「非魚的東西」（垃圾 / 寶物）──
  const nonFish = rollNonFish(rodDef);
  if (nonFish) {
    let coinsBase = 0;
    if (Array.isArray(nonFish.coins)) {
      const [lo, hi] = nonFish.coins;
      coinsBase = Math.floor(Math.random() * (hi - lo + 1)) + lo;
    }
    if (nonFish.material) {
      inc[nonFish.material.field] =
        (inc[nonFish.material.field] || 0) + (nonFish.material.qty || 1);
    }

    await client.miningProfilesCollection.updateOne(
      { userId, guildId },
      { $inc: inc, $set: set },
    );
    consumeFortune();

    let coinsAwarded = coinsBase;
    if (coinsBase > 0) {
      const grant = await grantCoins(client, {
        userId,
        guildId,
        username,
        member,
        amount: coinsBase,
        source: "fish_loot",
        meta: { item: nonFish.name, category: nonFish.category },
      }).catch(() => null);
      coinsAwarded = grant?.granted ?? coinsBase;
    }

    bus.emit("fish.done", {
      userId,
      guildId,
      caught: true as const,
      location,
      fishCountTotal: baseResult.fishCountTotal,
    });
    if (nonFish.material) {
      bus.emit("item.gained", {
        userId,
        guildId,
        itemType: "rare_item",
        itemId: nonFish.material.field,
        qty: nonFish.material.qty || 1,
        source: "fish",
      });
    }

    return {
      ...baseResult,
      nonFish: true,
      catchItem: nonFish,
      coinsAwarded,
      materialReward: nonFish.material
        ? { ...nonFish.material, name: nonFish.name, emoji: nonFish.emoji }
        : null,
    };
  }

  // ── 釣到魚 ──：依稀有度偏移後的權重抽魚。
  // 限時活動：限定魚混進該釣點魚群（getEffectiveFishWeights），活動「魚汛」再給稀有偏移加成。
  // 稀有魚餌：玩家自行開關（預設關閉），開啟且有庫存才吃掉 1 個換稀有偏移。
  // 只在真的上鉤時消耗——rareBonus 只影響「抽到哪種魚」，失敗時它沒起作用。
  const useRareBait = rareBaitAuto && rareBaitOwned > 0;
  const rareBonus =
    (rodDef.rareBonus || 0) +
    (foodFish.rare || 0) +
    eventEngine.getFishingRareBonus() +
    (useRareBait ? fishing.rareBaitBonus ?? 1 : 0);
  if (useRareBait) inc.rare_bait = (inc.rare_bait || 0) - 1;
  const caughtRoll = rollFishCatch(location, rodDef, rareBonus);
  if (!caughtRoll) return { ok: false as const, reason: "no_drop" as const };
  const { fishKey, fishDef, qty, bumperCatch } = caughtRoll;

  inc[`fish_bag.${fishKey}`] = qty;

  // 稀有道具掉落（例如熔岩湖的月光露水）
  const rareDrops: RareDropDef[] = [];
  for (const drop of rareItemDropsCfg()[location] || []) {
    if (Math.random() < (drop.chance || 0)) {
      inc[drop.field] = (inc[drop.field] || 0) + 1;
      rareDrops.push(drop);
    }
  }

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: set },
  );

  consumeFortune();

  // 釣魚紀錄（optional，供任務 / 排行榜使用）。連續釣魚交由批次一次 insertMany。
  if (client.fishLogsCollection) {
    const logDoc: FishLog = {
      user_id: userId,
      guild_id: guildId,
      fish: fishKey,
      location,
      ts: new Date(),
    };
    if (batchCtx?.logSink) {
      batchCtx.logSink.push(logDoc);
    } else {
      client.fishLogsCollection
        .insertOne(logDoc)
        .catch((e) => logger.error(`insert fish log: ${e}`));
    }
  }

  // 世界事件觸發 roll：fire-and-forget
  (require("../worldEvent/worldEventService") as typeof import("../worldEvent/worldEventService"))
    .rollTrigger(client, guildId, "fish_catch", { fish: fishKey })
    .catch(() => {});

  bus.emit("fish.done", {
    userId,
    guildId,
    caught: true as const,
    fish: fishKey,
    location,
    fishCountTotal: baseResult.fishCountTotal,
  });
  bus.emit("item.gained", {
    userId,
    guildId,
    itemType: "fish",
    itemId: fishKey,
    qty,
    source: "fish",
  });
  for (const drop of rareDrops) {
    bus.emit("item.gained", {
      userId,
      guildId,
      itemType: "rare_item",
      itemId: drop.field,
      qty: 1,
      source: "fish",
    });
  }

  return {
    ...baseResult,
    fish: fishKey,
    fishDef,
    qty,
    bumperCatch,
    rareDrops,
    usedRareBait: useRareBait,
    rareBaitOwned: Math.max(0, rareBaitOwned - (useRareBait ? 1 : 0)),
    fishBagCap: fishCap,
    fishBagUsed: fishUsed + qty,
  };
}

/** 連續釣魚進度回報的單竿結果 */
export interface FishBatchStep {
  n: number;
  kind: "fail" | "loot" | "fish";
  name?: string;
  emoji?: string;
  qty?: number;
}

/** 連續釣魚的彙總結果；rodDurabilityAfter / rod 於逐輪補上 */
export interface FishBatchAgg {
  ok: true;
  location: string;
  locDef: LocationDef;
  requested: number;
  maxCount: number;
  performed: number;
  ticketsSpent: number;
  freeFishesSpent: number;
  stoppedNoTicket: boolean;
  freeExhausted: boolean;
  caught: number;
  failed: number;
  fishByType: Record<
    string,
    { qty: number; name: string; emoji?: string; rarity?: string }
  >;
  legendaryCount: number;
  coinsAwarded: number;
  lootItems: string[];
  materials: Record<string, { qty: number; name: string; emoji?: string }>;
  rareDrops: Record<string, { qty: number; name?: string; emoji?: string }>;
  netFragments: number;
  rod: string | null;
  rodDurabilityAfter: number | null;
  rodBroke: boolean;
  rodBrokeFrom: string | null;
  stoppedLowDurability: boolean;
  lowDurabilityRod: string | null;
  stoppedEarly: boolean;
  newCooldownAt: number;
  fishCountTotal: number;
  xpGained: number;
  rareBaitUsed: number;
  rareBaitEnabled: boolean;
  rareBaitOwned: number;
}

export type FishBatchResult =
  | FishBatchAgg
  | { ok: false; reason: "disabled" | "invalid_location" }
  | { ok: false; reason: "level_locked"; required: number; current: number; passCount: number }
  | { ok: false; reason: "location_locked"; locDesc: string; locName: string }
  | { ok: false; reason: "low_durability"; rod: string | null }
  | {
      ok: false;
      reason: "cooldown_no_ticket" | "nothing";
      readyAt: number;
      free: freeActions.FreeActionState;
    };

// 連續釣魚（批次）：一次釣 count 竿，省去逐次點按。與挖礦 mineBatch 同構。
// 第一竿免費（需已過冷卻），之後每竿消耗 1 張 CD 縮短券；釣竿中途壞掉 → 立即停止。
// 重用單次 fish()，所有成功率、耐久、掉落、非魚物、稀有副產物都沿用單次邏輯。
export async function fishBatch(
  client: Client,
  {
    userId,
    guildId,
    member,
    username,
    location = "stream",
    count,
    onProgress,
  }: {
    userId: string;
    guildId: string;
    member?: MemberLike;
    username?: string;
    location?: string;
    count?: number;
    onProgress?: (p: {
      performed: number;
      requested: number;
      ticketsSpent: number;
      caught: number;
      failed: number;
      step?: FishBatchStep;
    }) => Promise<unknown>;
  },
): Promise<FishBatchResult> {
  if (!fishing?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }
  const bcfg = fishing?.batch || {};
  if (!bcfg.enabled) return { ok: false as const, reason: "disabled" as const };

  const locDef = locationsCfg()[location];
  if (!locDef) return { ok: false as const, reason: "invalid_location" as const };

  const profile = await getFishingProfile(client, userId, guildId);
  const now = Date.now();

  let batchPlayerLevel: number | null = null;
  const unlockLevel = bcfg.unlockLevel || 0;
  if (unlockLevel > 0 && !isBatchPassActive(profile)) {
    const userLevel = await client.userLevelsCollection
      ?.findOne({ userId, guildId })
      .catch(() => null);
    const lvl = userLevel?.level ?? 0;
    batchPlayerLevel = lvl;
    if (lvl < unlockLevel) {
      return {
        ok: false as const,
        reason: "level_locked" as const,
        required: unlockLevel,
        current: lvl,
        passCount: profile.batch_pass_count || 0,
      };
    }
  }

  // 釣場自身的地下城通關解鎖（熔岩湖需通關 10 次）：先擋，避免半途卡在鎖住的釣場。
  // 等級門檻（海邊 15 / 熔岩湖 40）已被 batch 解鎖等級（100）涵蓋，無需再查。
  if ((locDef.requireDungeonClears || 0) > (profile.dungeon_count || 0)) {
    return {
      ok: false as const,
      reason: "location_locked" as const,
      locDesc: locationUnlockDesc(location),
      locName: locDef.name || location,
    };
  }

  // CD 縮短券照常規：一張少 cdTicketReductionMs（預設 30 分）。連續釣魚時，每竿前若還在冷卻中，
  // 就依「剩餘冷卻 ÷ 每張券縮短量」無條件進位算出要花幾張券把冷卻清掉再下竿（冷卻 1 小時 → 2 張）。
  const reductionMs = fishing?.cdTicketReductionMs || 1800000;
  const maxCount = Math.max(1, bcfg.maxCount || 1);
  const requested = Math.min(Math.max(1, Math.floor(count || 1)), maxCount);
  const initiallyOnCooldown = (profile.fish_cooldown_at || 0) > now;

  const agg: FishBatchAgg = {
    ok: true as const,
    location,
    locDef,
    requested,
    maxCount,
    performed: 0,
    ticketsSpent: 0,
    freeFishesSpent: 0,
    stoppedNoTicket: false,
    freeExhausted: false,
    caught: 0,
    failed: 0,
    fishByType: {},
    legendaryCount: 0,
    coinsAwarded: 0,
    lootItems: [],
    materials: {},
    rareDrops: {},
    netFragments: 0,
    rod: profile.fishing_rod,
    rodDurabilityAfter: null,
    rodBroke: false,
    rodBrokeFrom: null,
    stoppedLowDurability: false,
    lowDurabilityRod: null,
    stoppedEarly: false,
    newCooldownAt: now,
    fishCountTotal: profile.fish_count_total || 0,
    xpGained: 0,
    rareBaitUsed: 0,
    rareBaitEnabled: profile.rare_bait_auto === true,
    rareBaitOwned: profile.rare_bait || 0,
  };

  // 整批共用：公會 buff 預先算一次逐輪傳入；fishLog 收集後一次 insertMany；
  // 經驗只 roll 不授予，最後匯總一次授予（比照 mineBatch）。
  const gc = await buffResolver.getGuildClubBuffs(client, userId, guildId).catch(() => null);
  const logSink: FishLog[] = [];
  let xpBaseSum = 0;
  const batchCtx: FishBatchCtx = { gc, logSink, deferXp: true, playerLevel: batchPlayerLevel };

  for (let i = 0; i < requested; i++) {
    const cur = await client.miningProfilesCollection.findOne(
      { userId, guildId },
      {
        projection: {
          fish_cooldown_at: 1,
          cd_ticket_count: 1,
          free_fish_used_date: 1,
          free_fish_used_count: 1,
          fishing_rod: 1,
          rod_durability: 1,
        },
      },
    );

    // 保護性中止：若釣竿再成功釣一次就會斷（耐久 ≤ 1），在斷掉前先停、不下這一竿，
    // 讓釣竿留在耐久 1、不退回竹釣竿。
    if (
      cur?.fishing_rod &&
      cur.fishing_rod !== "bamboo" &&
      typeof cur.rod_durability === "number" &&
      cur.rod_durability <= 1
    ) {
      agg.stoppedLowDurability = true;
      agg.lowDurabilityRod = cur.fishing_rod;
      agg.stoppedEarly = true;
      break;
    }

    const remaining = (cur?.fish_cooldown_at || 0) - Date.now();
    let spentThisIter = 0;
    // 訂閱者的免冷卻次數比券便宜，還有額度就不動券——交給 fish() 自己扣。
    const freeNow =
      remaining > 0 ? freeActions.resolve("fish", cur as MiningProfile, member) : null;
    if (remaining > 0 && freeNow!.left <= 0) {
      const need = Math.ceil(remaining / reductionMs);
      if ((cur?.cd_ticket_count || 0) < need) {
        agg.stoppedNoTicket = true;
        agg.freeExhausted = freeNow!.limit > 0;
        break;
      }
      const res = await client.miningProfilesCollection.updateOne(
        { userId, guildId, cd_ticket_count: { $gte: need } },
        { $inc: { cd_ticket_count: -need }, $set: { fish_cooldown_at: 0, updatedAt: new Date() } },
      );
      if (res.modifiedCount === 0) {
        agg.stoppedNoTicket = true;
        agg.freeExhausted = freeNow!.limit > 0;
        break;
      }
      spentThisIter = need;
      agg.ticketsSpent += need;
    }

    const r = await fish(client, { userId, guildId, location, member, username, batchCtx });
    if (!r.ok) {
      if (spentThisIter > 0) {
        await client.miningProfilesCollection
          .updateOne({ userId, guildId }, { $inc: { cd_ticket_count: spentThisIter } })
          .catch(() => {});
        agg.ticketsSpent -= spentThisIter;
      }
      break;
    }

    agg.performed++;
    if (r.usedFreeFish) agg.freeFishesSpent++;
    xpBaseSum += r.xpBase || 0;
    agg.newCooldownAt = r.newCooldownAt;
    agg.fishCountTotal = r.fishCountTotal;
    agg.rod = r.rodKey;
    // 失敗（魚跑了）那竿不扣耐久也不回報耐久，別把上一竿的值蓋成 undefined
    if (typeof r.rodDurabilityAfter === "number") agg.rodDurabilityAfter = r.rodDurabilityAfter;
    if (r.droppedNetFragment) agg.netFragments++;
    if ("usedRareBait" in r && r.usedRareBait) agg.rareBaitUsed++;
    if (typeof r.rareBaitOwned === "number") agg.rareBaitOwned = r.rareBaitOwned;

    let step: FishBatchStep;
    if (!r.caught) {
      agg.failed++;
      step = { n: agg.performed, kind: "fail" };
    } else if (r.nonFish) {
      agg.coinsAwarded += r.coinsAwarded || 0;
      if (r.catchItem) agg.lootItems.push(r.catchItem.name);
      if (r.materialReward) {
        const key = r.materialReward.field;
        if (!agg.materials[key]) {
          agg.materials[key] = {
            qty: 0,
            name: r.materialReward.name,
            emoji: r.materialReward.emoji,
          };
        }
        agg.materials[key].qty += r.materialReward.qty || 1;
      }
      step = {
        n: agg.performed,
        kind: "loot",
        name: r.catchItem?.name,
        emoji: r.catchItem?.emoji,
      };
    } else {
      agg.caught++;
      const fkey = r.fish!;
      if (!agg.fishByType[fkey]) {
        agg.fishByType[fkey] = {
          qty: 0,
          name: r.fishDef?.name || fkey,
          emoji: r.fishDef?.emoji,
          rarity: r.fishDef?.rarity,
        };
      }
      agg.fishByType[fkey].qty += r.qty || 1;
      if (r.fishDef?.rarity === "傳說") agg.legendaryCount += 1;
      for (const drop of r.rareDrops || []) {
        const key = drop.field;
        if (!agg.rareDrops[key]) {
          agg.rareDrops[key] = { qty: 0, name: drop.name || drop.item, emoji: drop.emoji };
        }
        agg.rareDrops[key].qty += 1;
      }
      step = {
        n: agg.performed,
        kind: "fish",
        name: r.fishDef?.name || r.fish,
        emoji: r.fishDef?.emoji,
        qty: r.qty || 1,
      };
    }

    if (onProgress) {
      await onProgress({
        performed: agg.performed,
        requested,
        ticketsSpent: agg.ticketsSpent,
        caught: agg.caught,
        failed: agg.failed,
        step,
      }).catch(() => {});
    }

    if (r.rodBroke) {
      agg.rodBroke = true;
      agg.rodBrokeFrom = r.rodKey;
      agg.stoppedEarly = true;
      break;
    }
  }

  // 本批 fishLog 一次寫入（fire-and-forget，不阻塞結算）
  if (client.fishLogsCollection && logSink.length > 0) {
    client.fishLogsCollection
      .insertMany(logSink, { ordered: false })
      .catch((e) => logger.error(`insert fish logs (batch): ${e}`));
  }

  // 整批經驗一次授予：等同逐竿授予的總量，但只打一次 UserLevels。
  if (xpBaseSum > 0) {
    agg.xpGained = await grantActivityXp(client, "fish", {
      userId,
      guildId,
      username,
      member,
      amount: xpBaseSum,
      meta: { batch: true, count: agg.performed },
    });
  }

  if (agg.performed === 0) {
    if (agg.stoppedLowDurability) {
      return { ok: false as const, reason: "low_durability" as const, rod: agg.lowDurabilityRod };
    }
    return {
      ok: false as const,
      reason: initiallyOnCooldown ? "cooldown_no_ticket" : "nothing",
      readyAt: profile.fish_cooldown_at,
      free: freeActions.resolve("fish", profile, member),
    };
  }
  return agg;
}

/** toggleRareBaitAuto 的回傳聯集 */
export type ToggleRareBaitResult =
  | { ok: false; reason: "disabled" }
  | { ok: true; enabled: boolean; owned: number };

// 切換「上鉤時自動吃稀有魚餌」開關（預設關閉）。存開關本身、不存加成值，
// 加成在每次釣魚時才依當下庫存換算。
export async function toggleRareBaitAuto(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string },
): Promise<ToggleRareBaitResult> {
  if (!client.miningProfilesCollection) return { ok: false as const, reason: "disabled" as const };

  const profile = await getOrCreate(client, userId, guildId);
  const enabled = profile.rare_bait_auto !== true;
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $set: { rare_bait_auto: enabled, updatedAt: new Date() } },
  );

  return { ok: true as const, enabled, owned: profile.rare_bait || 0 };
}

/** useCdTicket 的回傳聯集 */
export type UseCdTicketResult =
  | { ok: false; reason: "disabled" | "no_ticket" | "not_in_cooldown" | "retry" }
  | { ok: false; reason: "daily_limit"; limit: number }
  | {
      ok: true;
      clearedToReady: boolean;
      newCooldownAt: number;
      ticketsLeft: number;
      usedToday: number;
      dailyLimit: number;
      rodKey: string;
      rodDurability: number | null;
      rodMaxDurability: number | null;
      rareBaitEnabled: boolean;
      rareBaitOwned: number;
    };

// 冷卻中主動使用一張 CD 縮短券：直接縮短目前的釣魚冷卻。
// 與挖礦共用 cd_ticket_count 庫存與 cd_ticket_used_* 每日計數，
// 縮短量取 fishing.cdTicketReductionMs（預設 30 分），不足則歸零。
export async function useCdTicket(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string },
): Promise<UseCdTicketResult> {
  if (!fishing?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const profile = await getOrCreate(client, userId, guildId);
  const now = Date.now();

  if ((profile.cd_ticket_count || 0) <= 0) {
    return { ok: false as const, reason: "no_ticket" as const };
  }
  if ((profile.fish_cooldown_at || 0) <= now) {
    return { ok: false as const, reason: "not_in_cooldown" as const };
  }

  const today = DateTime.now().setZone("Asia/Taipei").toISODate();
  const dailyLimit = fishing?.cdTicketDailyUseLimit || 0;
  const usedToday =
    profile.cd_ticket_used_date === today ? profile.cd_ticket_used_count || 0 : 0;
  if (dailyLimit > 0 && usedToday >= dailyLimit) {
    return { ok: false as const, reason: "daily_limit" as const, limit: dailyLimit };
  }

  const reductionMs = fishing?.cdTicketReductionMs || 0;
  const newCooldownAt = Math.max(now, profile.fish_cooldown_at - reductionMs);
  const clearedToReady = newCooldownAt <= now;

  const res = await client.miningProfilesCollection.updateOne(
    {
      userId,
      guildId,
      cd_ticket_count: { $gte: 1 },
      fish_cooldown_at: { $gt: now },
    },
    [
      {
        $set: {
          cd_ticket_count: { $add: ["$cd_ticket_count", -1] },
          fish_cooldown_at: newCooldownAt,
          cd_ticket_used_date: today,
          cd_ticket_used_count: {
            $cond: [
              { $eq: ["$cd_ticket_used_date", today] },
              { $add: [{ $ifNull: ["$cd_ticket_used_count", 0] }, 1] },
              1,
            ],
          },
          updatedAt: "$$NOW",
        },
      },
    ],
  );

  if (res.modifiedCount === 0) {
    return { ok: false as const, reason: "retry" as const };
  }

  return {
    ok: true as const,
    clearedToReady,
    newCooldownAt,
    ticketsLeft: (profile.cd_ticket_count || 0) - 1,
    usedToday: usedToday + 1,
    dailyLimit,
    rodKey: profile.fishing_rod || "bamboo",
    rodDurability: profile.rod_durability,
    rodMaxDurability: await effectiveRodMax(client, userId, guildId, profile),
    rareBaitEnabled: profile.rare_bait_auto === true,
    rareBaitOwned: profile.rare_bait || 0,
  };
}

// 判斷某地點對玩家是否已解鎖（等級 + 地下城通關）。
// 供冷卻畫面切換地點時用，避免把鎖住的釣場存成預設。
export async function isLocationUnlocked(
  client: Client,
  {
    userId,
    guildId,
    location,
    profile,
  }: {
    userId: string;
    guildId: string;
    location: string;
    profile?: MiningProfile | null;
  },
): Promise<boolean> {
  const locDef = locationsCfg()[location];
  if (!locDef) return false;
  if ((locDef.unlockLevel || 0) > 0) {
    const userLevel = await client.userLevelsCollection
      ?.findOne({ userId, guildId })
      .catch(() => null);
    if ((userLevel?.level ?? 0) < locDef.unlockLevel!) return false;
  }
  if ((locDef.requireDungeonClears || 0) > 0) {
    const p = profile || (await getFishingProfile(client, userId, guildId));
    if ((p.dungeon_count || 0) < locDef.requireDungeonClears!) return false;
  }
  return true;
}
