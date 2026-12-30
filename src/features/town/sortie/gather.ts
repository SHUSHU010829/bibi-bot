// 礦坑、水域、打工的一段收穫。掉落表、加成與耐久規則沿用原本系統，
// 差別只在結果先進 haul，等收工或失敗結算時才入帳。
import type { Client } from "discord.js";
import { mining, fishing, craft } from "../../../config";
import type { MiningProfile, SortieHaul } from "../../../types/db";
import type { MemberLike } from "../../../utils/memberRoles";
import { getOrCreate } from "../../mining/miningProfile";
import * as dropTable from "../../mining/dropTable";
import { weightedRandom } from "../../mining/weightedRandom";
import { oreLabel } from "../../mining/oreLabel";
import * as deepMineService from "../../mining/deepMineService";
import * as buffResolver from "../../buff/buffResolver";
import * as worldEventBuffs from "../../worldEvent/worldEventBuffs";
import * as eventEngine from "../../event/eventEngine";
import * as cookService from "../../fishing/cookService";
import { netExtraChance } from "../../fishing/fishingNet";
import { fishSuccessRate, rollFishCatch, rollNonFish } from "../../fishing/fishService";
import * as workService from "../../work/workService";
import grantActivityXp = require("../../leveling/grantActivityXp");
import { addCoins, addItem, cfg, stochasticRound } from "./rules";

export interface GatherActor {
  userId: string;
  guildId: string;
  member?: MemberLike;
}

export interface GatherInput {
  actor: GatherActor;
  haul: SortieHaul;
  portions: number;
  /** 第三段才出得了稀有素材 */
  rare: boolean;
  hot: boolean;
  yieldMult: number;
  /** 冒險者：稀有素材機率倍率 */
  rareMult?: number;
  /** 冒險者「獵王」：mini-BOSS 削弱 */
  bossEase?: number;
  /** 這趟帶了撈網：釣到魚時有機率多 1 條 */
  net?: boolean;
}

/** 回傳這一段要顯示給玩家看的文字 */
export type GatherReport = string[];

export const RARE_ORES = ["diamond", "magic_crystal"];
export const RARE_MATERIAL_FIELDS = ["backpack.moonlight_dew", "treasure_map_fragments"];

export const fishLabel = (key: string): string => {
  const def =
    eventEngine.resolveFishDef(key) ||
    (fishing.fish as Record<string, { name?: string; emoji?: string } | undefined>)[key];
  return `${def?.emoji || "🐟"} ${def?.name || "神秘的魚"}`;
};

const rareWeight = (hot: boolean, mult = 1) => cfg().rareBoost * (hot ? cfg().hotZoneMult : 1) * mult;

function rollOre(luckBonus: number, rare: boolean, hot: boolean, rareMult?: number): string {
  const weights: Record<string, number> = {};
  for (const [ore, weight] of Object.entries(dropTable.adjustedWeights(luckBonus))) {
    if (RARE_ORES.includes(ore)) {
      if (rare) weights[ore] = weight * rareWeight(hot, rareMult);
    } else {
      weights[ore] = weight;
    }
  }
  return weightedRandom(weights) as string;
}

/** 深層礦脈：伺服器解鎖且玩家等級夠，第三段改挖深層 */
export async function canDeepMine(client: Client, actor: GatherActor): Promise<boolean> {
  if (!deepMineService.isEnabled()) return false;
  if (!(await deepMineService.isUnlocked(client, actor.guildId))) return false;
  const level = await client.userLevelsCollection
    .findOne({ userId: actor.userId, guildId: actor.guildId })
    .catch(() => null);
  return (level?.level ?? 0) >= (mining.deepVein?.unlockLevel ?? 0);
}

export async function gatherMine(client: Client, input: GatherInput): Promise<GatherReport> {
  const { actor, haul, portions, rare, hot, yieldMult } = input;
  const { userId, guildId, member } = actor;
  const profile = await getOrCreate(client, userId, guildId);
  const gc = await buffResolver.getGuildClubBuffs(client, userId, guildId);
  const deep = rare && (await canDeepMine(client, actor));
  const actions = stochasticRound(portions * cfg().actionsPerPortion);

  let pickaxe = profile.pickaxe;
  let durability = pickaxe !== "wood" && typeof profile.pickaxe_durability === "number"
    ? profile.pickaxe_durability
    : null;
  let potions = profile.luck_potion_uses || 0;
  const resolve = (luckPotionUses: number) =>
    buffResolver.getMiningResolve(client, userId, guildId, member, {
      profile: { ...profile, pickaxe, luck_potion_uses: luckPotionUses },
      gc,
    });
  let buffs = { potion: await resolve(1), plain: await resolve(0) };

  const gained: Record<string, number> = {};
  let potionsUsed = 0;
  let foodUses = 0;
  let worn = 0;
  let broke = false;

  for (let i = 0; i < actions; i += 1) {
    // 深層礦脈不看幸運，不消耗幸運藥水與料理次數
    const buff = !deep && potions > 0 ? buffs.potion : buffs.plain;
    if (buff.consume.usePotion) {
      potions -= 1;
      potionsUsed += 1;
    }
    if (!deep && buff.foodLuckBonus > 0) foodUses += 1;

    const deepRoll = deep ? deepMineService.rollDeep(gc.buffsByType.deep_mining_luck_pct || 0) : null;
    const ore = deepRoll?.ore ?? rollOre(buff.luckBonus, rare, hot, input.rareMult);
    const qty = deepRoll?.qty ?? dropTable.randQty(ore, buff.qtyBonus);
    gained[ore] = (gained[ore] || 0) + qty;
    haul.ores.push([ore, qty]);
    haul.xp += grantActivityXp.roll("mine");

    if (durability !== null) {
      durability -= 1;
      worn += 1;
      if (durability <= 0) {
        durability = null;
        broke = true;
        pickaxe = "wood";
        buffs = { potion: await resolve(1), plain: await resolve(0) };
      }
    }
  }

  if (broke) {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId, pickaxe: profile.pickaxe },
      { $set: { pickaxe: "wood", pickaxe_durability: null, pickaxe_max_durability: null, updatedAt: new Date() } },
    );
  } else if (worn > 0) {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId, pickaxe: profile.pickaxe },
      { $inc: { pickaxe_durability: -worn }, $set: { updatedAt: new Date() } },
    );
  }
  if (potionsUsed > 0) {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId },
      { $inc: { luck_potion_uses: -potionsUsed } },
    );
  }
  if (foodUses > 0) {
    await cookService.consumeMineLuckUses(client, userId, guildId, profile, foodUses);
  }

  const lines: string[] = [];
  const shown: string[] = [];
  for (const [ore, qty] of Object.entries(gained)) {
    const scaled = stochasticRound(qty * yieldMult);
    addItem(haul, `backpack.${ore}`, scaled);
    if (scaled > 0) shown.push(`${oreLabel(ore)} ×${scaled}`);
  }
  if (deep) {
    lines.push("⛏️ 這一段深入了**深層礦脈**");
    if (hot || (input.rareMult ?? 1) > 1) lines.push("-# 熱區與職業的稀有加倍不影響深層礦脈");
  }
  lines.push(shown.length ? shown.join("　") : "什麼都沒挖到");
  if (broke) lines.push("💥 鎬子斷了，之後改用木鎬");
  return lines;
}

interface RareDropDef {
  field: string;
  chance?: number;
  name?: string;
  emoji?: string;
}

export async function gatherWater(
  client: Client,
  location: string,
  input: GatherInput,
): Promise<GatherReport> {
  const { actor, haul, portions, rare, hot, yieldMult } = input;
  const { userId, guildId } = actor;
  const profile: MiningProfile = await getOrCreate(client, userId, guildId);
  const gc = await buffResolver.getGuildClubBuffs(client, userId, guildId);
  const casts = stochasticRound(portions * cfg().actionsPerPortion);

  const rods = fishing.rods as unknown as Record<string, Parameters<typeof rollNonFish>[0] & { successBonus?: number }>;
  let rodKey = profile.fishing_rod || "bamboo";
  let durability = rodKey !== "bamboo" && typeof profile.rod_durability === "number"
    ? profile.rod_durability
    : null;
  let bait = profile.rare_bait_auto === true ? profile.rare_bait || 0 : 0;
  const foodFish = cookService.getFoodFishBonus(profile);
  const netFragChance = craft?.fishingNet?.dropChancePerFish ?? 0;
  const rareDropDefs =
    (fishing.rareItemDrops as unknown as Record<string, RareDropDef[] | undefined>)[location] || [];

  const fishGained: Record<string, number> = {};
  const materials: Record<string, { qty: number; label: string }> = {};
  const addMaterial = (field: string, qty: number, label: string) => {
    materials[field] = { qty: (materials[field]?.qty || 0) + qty, label };
  };
  let coins = 0;
  let netExtra = 0;
  let baitUsed = 0;
  let worn = 0;
  let broke = false;

  for (let i = 0; i < casts; i += 1) {
    haul.xp += grantActivityXp.roll("fish");
    if (netFragChance > 0 && Math.random() < netFragChance) {
      addMaterial("broken_net_fragments", 1, "🕸️ 破損漁網碎片");
    }
    const rodDef = rods[rodKey] || rods.bamboo;
    const rate = fishSuccessRate({ rodDef, foodSuccess: foodFish.success, netActive: false, gc, guildId });
    if (Math.random() >= rate) continue;

    if (durability !== null) {
      durability -= 1;
      worn += 1;
      if (durability <= 0) {
        durability = null;
        broke = true;
        rodKey = "bamboo";
      }
    }

    const other = rollNonFish(rodDef);
    if (other && (!other.material || rare)) {
      if (Array.isArray(other.coins)) {
        const [lo, hi] = other.coins;
        coins += Math.floor(Math.random() * (hi - lo + 1)) + lo;
      }
      if (other.material) {
        addMaterial(other.material.field, other.material.qty || 1, `${other.emoji} ${other.name}`);
      }
      continue;
    }

    let rareBonus =
      (rodDef.rareBonus || 0) + (foodFish.rare || 0) + eventEngine.getFishingRareBonus();
    if (bait > 0) {
      bait -= 1;
      baitUsed += 1;
      rareBonus += fishing.rareBaitBonus ?? 1;
    }
    const caught = rollFishCatch(location, rodDef, rareBonus);
    if (!caught) continue;
    fishGained[caught.fishKey] = (fishGained[caught.fishKey] || 0) + caught.qty;
    haul.fishes.push([caught.fishKey, caught.qty]);
    if (input.net && Math.random() < netExtraChance()) {
      fishGained[caught.fishKey] += 1;
      netExtra += 1;
    }

    for (const drop of rareDropDefs) {
      const isRare = RARE_MATERIAL_FIELDS.includes(drop.field);
      if (isRare && !rare) continue;
      const chance = (drop.chance || 0) * (isRare ? rareWeight(hot, input.rareMult) : 1);
      if (Math.random() < chance) {
        addMaterial(drop.field, 1, `${drop.emoji || "✨"} ${drop.name || "稀有素材"}`);
      }
    }
  }

  if (broke) {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId, fishing_rod: profile.fishing_rod },
      { $set: { fishing_rod: "bamboo", rod_durability: null, rod_max_durability: null, updatedAt: new Date() } },
    );
  } else if (worn > 0) {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId, fishing_rod: profile.fishing_rod },
      { $inc: { rod_durability: -worn }, $set: { updatedAt: new Date() } },
    );
  }
  const inc: Record<string, number> = {};
  if (baitUsed) inc.rare_bait = -baitUsed;
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { ...(Object.keys(inc).length ? { $inc: inc } : {}), $set: { last_fish_location: location, updatedAt: new Date() } },
  );
  if (casts > 0) await cookService.consumeFishFortuneUses(client, userId, guildId, profile, casts);

  const shown: string[] = [];
  for (const [key, qty] of Object.entries(fishGained)) {
    const scaled = stochasticRound(qty * yieldMult);
    addItem(haul, `fish_bag.${key}`, scaled);
    if (scaled > 0) shown.push(`${fishLabel(key)} ×${scaled}`);
  }
  for (const [field, m] of Object.entries(materials)) {
    const scaled = stochasticRound(m.qty * yieldMult);
    addItem(haul, field, scaled);
    if (scaled > 0) shown.push(`${m.label} ×${scaled}`);
  }
  const scaledCoins = Math.floor(coins * yieldMult);
  addCoins(haul, "fish_loot", scaledCoins);
  if (scaledCoins > 0) shown.push(`💰 ${scaledCoins.toLocaleString()} 幣`);

  const lines = [shown.length ? shown.join("　") : "魚都跑光了"];
  if (netExtra > 0) lines.push(`-# 🕸️ 撈網多撈了 ${netExtra} 條`);
  if (broke) lines.push("💥 釣竿斷了，之後改用竹釣竿");
  return lines;
}

export async function gatherWork(
  client: Client,
  workTypeKey: string,
  input: GatherInput,
): Promise<GatherReport> {
  const { actor, haul, yieldMult } = input;
  const { userId, guildId } = actor;
  const profile = await client.workProfilesCollection.findOne({ userId, guildId });
  const workCount = profile?.work_count_total || 0;
  const lines: string[] = [];

  for (let shift = 0; shift < cfg().work.shiftsPerTrip; shift += 1) {
    const roll = await workService.rollWorkPay(client, {
      userId,
      guildId,
      workTypeKey,
      workCount: workCount + shift,
    });
    const amount = Math.max(
      1,
      Math.floor(roll.baseAmount * roll.eventMult * (1 + roll.foodWorkBonus) * yieldMult * cfg().work.payMult),
    );
    addCoins(haul, "work", amount);
    haul.xp += grantActivityXp.roll("work");
    haul.workShifts += 1;
    lines.push(`${roll.workType.emoji || "💼"} ${roll.job}　**+${amount.toLocaleString()}** 幣`);
    if (roll.eventText) lines.push(`-# ${roll.eventText}`);
    if (roll.miningProfile && roll.foodWorkBonus > 0) {
      await cookService.consumeWorkIncomeUse(client, userId, guildId, roll.miningProfile);
    }
  }

  await client.workProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: { work_count_total: cfg().work.shiftsPerTrip },
      $set: { updatedAt: new Date() },
      $setOnInsert: { userId, guildId, createdAt: new Date() },
    },
    { upsert: true },
  );
  return lines;
}

/** 冷卻類世界事件讓該地點風險降一級 */
export function cooldownEventActive(guildId: string, location: "mine" | "water"): boolean {
  const buffs = worldEventBuffs.getCachedBuffs(guildId);
  const pct = location === "mine" ? buffs.mining_cooldown_pct : buffs.fishing_cooldown_pct;
  return (pct || 0) > 0;
}

/** 鎮上沒有釣魚冷卻：料理與宴會的「釣魚冷卻縮短」改成水域收穫加成 */
export async function waterHasteBonus(client: Client, { userId, guildId }: GatherActor): Promise<number> {
  const profile = await getOrCreate(client, userId, guildId);
  const { activeBanquet } = await buffResolver.getGuildClubBuffs(client, userId, guildId);
  const banquetPct = (activeBanquet?.buffs || [])
    .filter((b) => b.type === "fishing_cooldown_pct")
    .reduce((sum, b) => sum + b.value, 0);
  return cookService.getFoodFishHaste(profile) + banquetPct / 100;
}
