import "colors";
import type { Client } from "discord.js";
import { mining, craft, dungeon, fishing } from "../../config";
import {
  getOrCreate,
  backpackCapacity,
  backpackUsed,
  ORE_KEYS,
} from "./miningProfile";
import { SPECIAL_MAT_FIELDS, isFishMaterial, ownedMaterial } from "./craftMaterials";
import { EQUIP_SLOTS, MIN_BASE_WITH_BONUS, bonusOf, type EquipSlot } from "./equipDurability";
import * as trapTiers from "../farm/trapTiers";
import type { MiningProfile } from "../../types/db";
import type { OreDef } from "./dropTable";

// 鎬子 / 武器 / 釣竿階級（用於判定升級 / 同級 / 降級）
export const PICKAXE_TIER: Record<string, number> = { wood: 0, iron: 1, gold: 2, diamond: 3, magic: 4 };
export const WEAPON_TIER: Record<string, number> = {
  fist: 0,
  iron_sword: 1,
  steel_sword: 2,
  gold_sword: 3,
  diamond_sword: 4,
  legendary_sword: 5,
  magic_sword: 6,
};
export const ROD_TIER: Record<string, number> = { bamboo: 0, carbon: 1, gold: 2, mythril: 3, magic: 4 };
// Phase H+ 盾牌階級（v1：鐵盾 / 鋼盾；v2：黃金 / 鑽石 / 傳說）
const SHIELD_TIER: Record<string, number> = {
  iron_shield: 1,
  steel_shield: 2,
  gold_shield: 3,
  diamond_shield: 4,
  legendary_shield: 5,
  magic_shield: 6,
};

// 傳說碎片 key（對外保留）
export const FRAGMENT_KEY = "legendary_fragment";

/** craft.json 的一筆配方。result 的欄位依 type 而異（qty / quality / tier 只有部分用得到）。 */
export interface CraftRecipe {
  id: string;
  name: string;
  emoji?: string;
  materials?: Record<string, number>;
  result?: {
    type?: string;
    id?: string;
    qty?: number;
    quality?: string;
    tier?: string;
  };
  requires?: { equipped?: string };
}

/** 裝備定義：這支只用到耐久與顯示欄位 */
interface CraftEquipDef {
  name?: string;
  emoji?: string;
  durability?: number | null;
}

// craft.json 推出來的 materials 會是「每個配方各自的字面量 key」聯集，彼此不相容，
// 所以這裡統一收斂成 CraftRecipe[]（materials 為開放的 Record）。
export function craftRecipes(): CraftRecipe[] {
  return (craft.recipes || []) as unknown as CraftRecipe[];
}

export function getRecipe(recipeId: string): CraftRecipe | null {
  return (craftRecipes()).find((r) => r.id === recipeId) || null;
}

interface SlotSpec {
  defs: Record<string, CraftEquipDef>;
  tiers: Record<string, number>;
  equippedField: "weapon" | "fishing_rod" | "shield" | "pickaxe";
  durabilityField: "weapon_durability" | "rod_durability" | "shield_durability" | "pickaxe_durability";
  maxDurabilityField:
    | "weapon_max_durability"
    | "rod_max_durability"
    | "shield_max_durability"
    | "pickaxe_max_durability";
  bonusField: string;
  defaultId: string | null;
}

// 同級 / 降級替換時，若身上這件裝備本身有升級配方，玩家多半是想升級卻挑到同階配方
// （「鑽石鎬」vs「魔晶鎬（升級鑽石鎬）」），把正確配方一起回給呈現層當提示。
function upgradeRecipeFor(
  slot: SlotSpec,
  curId: string | null,
  curTier: number,
  pickedId: string,
): CraftRecipe | null {
  return (
    (craftRecipes()).find(
      (r) =>
        r.id !== pickedId &&
        r.requires?.equipped === curId &&
        (slot.tiers[r.result?.id as string] ?? 0) > curTier,
    ) || null
  );
}

// 依手上材料算這個配方最多能合成幾次（取各材料 floor(have/need) 的最小值）。
export function maxCraftTimes(profile: MiningProfile, recipe: CraftRecipe): number {
  let times = Infinity;
  for (const [mat, need] of Object.entries(recipe.materials || {})) {
    if (need <= 0) continue;
    times = Math.min(times, Math.floor(ownedMaterial(profile, mat) / need));
  }
  return Number.isFinite(times) ? Math.max(0, times) : 0;
}

/**
 * 把配方材料換算成 $inc 的扣帳欄位：特殊材料（碎片）走 profile 獨立欄位、
 * 魚走 fish_bag、其餘走 backpack。原本這段在八個 craftXxx 裡各複製一份，
 * 只要其中一份漏改就會扣錯欄位，所以收斂成一支。
 */
function applyMaterialCost(
  inc: Record<string, number>,
  materials: Record<string, number> | undefined,
  times = 1,
): void {
  for (const [mat, need] of Object.entries(materials || {})) {
    const total = need * times;
    const field = SPECIAL_MAT_FIELDS[mat as keyof typeof SPECIAL_MAT_FIELDS];
    if (field) {
      inc[field] = (inc[field] || 0) - total;
    } else if (isFishMaterial(mat)) {
      inc[`fish_bag.${mat}`] = (inc[`fish_bag.${mat}`] || 0) - total;
    } else {
      inc[`backpack.${mat}`] = (inc[`backpack.${mat}`] || 0) - total;
    }
  }
}

export interface MissingMaterial {
  mat: string;
  need: number;
  have: number;
}

/** 材料檢查：不足的逐項列出（times>1 時 need 已乘上次數） */
function missingMaterials(
  profile: MiningProfile,
  recipe: CraftRecipe,
  times = 1,
): MissingMaterial[] {
  const missing: MissingMaterial[] = [];
  for (const [mat, need] of Object.entries(recipe.materials || {})) {
    const totalNeed = need * times;
    const have = ownedMaterial(profile, mat);
    if (have < totalNeed) missing.push({ mat, need: totalNeed, have });
  }
  return missing;
}

// 依裝備類型回傳該裝備的定義表與玩家身上的對應欄位名稱。
function resolveSlot(type: string): SlotSpec {
  if (type === "weapon") {
    return {
      defs: (dungeon.weapons || {}) as Record<string, CraftEquipDef>,
      tiers: WEAPON_TIER,
      equippedField: "weapon",
      durabilityField: "weapon_durability",
      maxDurabilityField: "weapon_max_durability",
      bonusField: EQUIP_SLOTS.weapon.bonusField,
      defaultId: "fist",
    };
  }
  if (type === "rod") {
    return {
      defs: (fishing.rods || {}) as Record<string, CraftEquipDef>,
      tiers: ROD_TIER,
      equippedField: "fishing_rod",
      durabilityField: "rod_durability",
      maxDurabilityField: "rod_max_durability",
      bonusField: EQUIP_SLOTS.rod.bonusField,
      defaultId: "bamboo",
    };
  }
  if (type === "shield") {
    return {
      defs: (dungeon.shields || {}) as Record<string, CraftEquipDef>,
      tiers: SHIELD_TIER,
      equippedField: "shield",
      durabilityField: "shield_durability",
      maxDurabilityField: "shield_max_durability",
      bonusField: EQUIP_SLOTS.shield.bonusField,
      defaultId: null, // 沒裝盾代表赤手 — defaultId 為 null
    };
  }
  // 預設視為鎬子
  return {
    defs: (mining.pickaxes || {}) as Record<string, CraftEquipDef>,
    tiers: PICKAXE_TIER,
    equippedField: "pickaxe",
    durabilityField: "pickaxe_durability",
    maxDurabilityField: "pickaxe_max_durability",
    bonusField: EQUIP_SLOTS.pickaxe.bonusField,
    defaultId: "wood",
  };
}

/** 所有 craftXxx 成功時共通的欄位 */
interface CraftOkBase {
  ok: true;
  recipe: CraftRecipe;
  type: string;
  resultId: string;
  resultName: string;
  resultEmoji: string;
  craftCountTotal: number;
}

/** 各合成分支額外回傳的欄位；依 result.type 不同只會帶其中幾個，呈現層按 type 讀 */
interface CraftOkExtras {
  durability?: number | null;
  isUpgrade?: boolean;
  bonusBefore?: number;
  bonusAfter?: number;
  quality?: "high" | "low";
  appraiseTs?: number;
  appraiseQty?: number;
  oreName?: string;
  oreEmoji?: string;
  oreQty?: number;
  usesAdded?: number;
  usesTotal?: number;
  ammoAfter?: number;
  mapsAfter?: number;
  blocksAdded?: number;
  blocksAfter?: number;
  blocksPerCraft?: number;
  blockChancePct?: number;
  tierName?: string;
  maxStack?: number;
  maxStock?: number;
  stockAfter?: number;
  coinCost?: number;
}

export type CraftResult =
  | (CraftOkBase & CraftOkExtras)
  | { ok: false; reason: "disabled" | "no_recipe" }
  | { ok: false; reason: "insufficient"; missing: MissingMaterial[]; recipe: CraftRecipe }
  | {
      ok: false;
      reason: "requires_equipped";
      recipe: CraftRecipe;
      type: string;
      needEquipped: string;
      needEquippedName: string;
      currentName: string;
    }
  | {
      ok: false;
      reason: "confirm_needed";
      recipe: CraftRecipe;
      type: string;
      current: { id: string | null; durability: number | null; bonus: number };
      isUpgrade: boolean;
      relation: "upgrade" | "same" | "downgrade";
      upgradeRecipe: CraftRecipe | null;
    }
  | { ok: false; reason: "trap_full"; current: number; maxStack: number; recipe: CraftRecipe }
  | {
      ok: false;
      reason: "backpack_full";
      capacity: number;
      used: number;
      need: number;
      recipe: CraftRecipe;
    }
  | { ok: false; reason: "stock_limit"; maxStock: number; have: number; recipe: CraftRecipe }
  | { ok: false; reason: "insufficient_coins"; need: number; have: number; recipe: CraftRecipe }
  | { ok: false; reason: "already_owned"; recipe: CraftRecipe };

export interface CraftItemArgs {
  userId: string;
  guildId: string;
  recipeId: string;
  confirm?: boolean;
  craftAll?: boolean;
}

// 合成裝備（鎬子 / 武器）。confirm=true 時略過「替換仍可用裝備」的二次確認。
export async function craftItem(
  client: Client,
  { userId, guildId, recipeId, confirm = false, craftAll = false }: CraftItemArgs,
): Promise<CraftResult> {
  if (!mining.enabled || !craft.recipes) return { ok: false as const, reason: "disabled" as const };
  if (!client.miningProfilesCollection) return { ok: false as const, reason: "disabled" as const };

  const recipe = getRecipe(recipeId);
  if (!recipe) return { ok: false as const, reason: "no_recipe" as const };

  const type = recipe.result?.type || "pickaxe";
  const resultId = recipe.result?.id as string;

  // 維修工具：消耗品，不走 equipment slot 替換流程
  if (type === "repair_tool") {
    return craftRepairTool(client, { userId, guildId, recipe, tier: resultId });
  }

  // 撈網：消耗 broken_net_fragment，累加 fishing_net_uses
  if (type === "fishing_net") {
    return craftFishingNet(client, { userId, guildId, recipe });
  }

  // 賭石碎石：消耗碎石，設定 pending_appraisal（synthetic）等玩家點「立刻賭石」
  if (type === "stone_appraisal_trigger") {
    return craftStoneAppraisalTrigger(client, {
      userId, guildId, recipe,
      quality: recipe.result?.quality === "high" ? "high" : "low",
      craftAll,
    });
  }

  // 高級陷阱：自動使用，累加 advanced_trap_uses（上限 12）
  if (type === "advanced_trap") {
    return craftAdvancedTrap(client, { userId, guildId, recipe });
  }

  // 藏寶圖：累加 treasure_maps（無上限，到 /背包 探險道具區按使用觸發）
  if (type === "treasure_map") {
    return craftTreasureMap(client, { userId, guildId, recipe });
  }

  // 礦石回收：把素材熔回礦石（例：破損陷阱碎片 → 鐵礦）
  if (type === "ore") {
    return craftOre(client, { userId, guildId, recipe });
  }

  // 封魔彈藥：魔王戰專用消耗品，庫存上限 1（一隻魔王用得掉一個）
  if (type === "sealing_ammo") {
    return craftSealingAmmo(client, { userId, guildId, recipe });
  }

  // 討伐道具（炸藥包 / 燃燒彈 / 雷符）：與封魔彈藥同屬「魔王戰消耗品」，只是可以囤好幾個
  if (type === "boss_item") {
    return craftBossItem(client, { userId, guildId, recipe });
  }

  // 拓荒錘：主線活動的參與門檻，非消耗品，持有一把即可
  if (type === "pioneer_hammer") {
    return craftPioneerHammer(client, { userId, guildId, recipe });
  }

  const slot = resolveSlot(type);
  const targetDef = slot.defs[resultId];
  if (!targetDef) return { ok: false as const, reason: "no_recipe" as const };

  const profile = await getOrCreate(client, userId, guildId);

  // 升級型配方：材料較省，但必須正在裝備指定的前一階裝備（會被覆蓋掉）
  const needEquipped = recipe.requires?.equipped;
  if (needEquipped && (profile[slot.equippedField] || slot.defaultId) !== needEquipped) {
    const equippedId = profile[slot.equippedField];
    return {
      ok: false as const,
      reason: "requires_equipped" as const,
      recipe,
      type,
      needEquipped,
      needEquippedName: slot.defs[needEquipped]?.name || needEquipped,
      currentName: (equippedId ? slot.defs[equippedId]?.name : undefined) || "（未裝備）",
    };
  }

  // 材料檢查
  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, recipe };
  }

  // 替換確認：目前裝備非預設且仍有耐久時，無論升級 / 同級 / 降級都先要求確認
  const curId = profile[slot.equippedField] || slot.defaultId;
  const curDurability = profile[slot.durabilityField];
  const curTier = slot.tiers[curId as string] ?? 0;
  const newTier = slot.tiers[resultId] ?? 0;
  const hasUsable =
    curId !== slot.defaultId &&
    typeof curDurability === "number" &&
    curDurability > 0;
  if (!confirm && hasUsable) {
    let relation: "upgrade" | "same" | "downgrade" = "same";
    if (newTier > curTier) relation = "upgrade";
    else if (newTier < curTier) relation = "downgrade";
    return {
      ok: false as const,
      reason: "confirm_needed" as const,
      recipe,
      type,
      current: { id: curId, durability: curDurability, bonus: bonusOf(profile, type as EquipSlot) },
      isUpgrade: Boolean(needEquipped),
      relation,
      upgradeRecipe:
        relation === "upgrade" ? null : upgradeRecipeFor(slot, curId, curTier, recipe.id),
    };
  }

  // 扣材料（傳說碎片走獨立欄位、魚走 fish_bag）+ 換裝備 + craft_count_total
  const inc: Record<string, number> = { craft_count_total: 1 };
  applyMaterialCost(inc, recipe.materials);
  // 儲存的最大耐久一律是「原始上限」（config durability）；公會鐵匠鋪加成不寫死進 DB，
  // 由讀取端動態換算。新裝備現值直接補到「有效上限」，讓剛打造的裝備吃滿當前加成。
  //
  // *_max_durability_bonus（維修工具 maxDelta / 磨石 -10 的累計）只有「升級型配方」
  // （recipe.requires.equipped：拿身上那件去換下一階）才沿用——升級是同一把裝備的延續，
  // 傳說維修工具養出來的 +N 與磨石磨出來的 -N 都該跟著走。
  // 重新打造（非升級配方）產出的是全新一把，bonus 一律歸零。
  // 沿用時帶著大負值 bonus 去換低階裝備會把上限壓到 0 甚至負數（磨石只保證「相對舊 base」
  // 不低於 10），所以夾到「base + bonus >= 10」為止。
  const isUpgrade = Boolean(needEquipped);
  const baseDurability = targetDef.durability ?? null;
  let currentDurability = baseDurability;
  let newBonus: number | null = null;
  const prevBonus = bonusOf(profile, type as EquipSlot);
  if (typeof baseDurability === "number") {
    const buildingService = require("../guild_club/buildingService") as typeof import("../guild_club/buildingService");
    const pct = await buildingService.getEquipmentMaxDurabilityPct(client, userId, guildId);
    newBonus = isUpgrade ? Math.max(prevBonus, MIN_BASE_WITH_BONUS - baseDurability) : 0;
    currentDurability =
      buildingService.effectiveMaxDurability(baseDurability, pct) + newBonus;
  }

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: inc,
      $set: {
        [slot.equippedField]: resultId,
        [slot.durabilityField]: currentDurability,
        // 鎬子 / 釣竿 / 武器同步設定原始最大耐久上限
        ...(slot.maxDurabilityField ? { [slot.maxDurabilityField]: baseDurability } : {}),
        ...(slot.bonusField && newBonus !== null ? { [slot.bonusField]: newBonus } : {}),
        updatedAt: new Date(),
      },
    }
  );

  return {
    ok: true as const,
    recipe,
    type,
    resultId,
    resultName: targetDef.name || resultId,
    resultEmoji: targetDef.emoji || "",
    durability: currentDurability,
    isUpgrade,
    // 給呈現層說明「上限加成／磨損」的去向：升級沿用、重新打造歸零。
    bonusBefore: prevBonus,
    bonusAfter: newBonus ?? 0,
    craftCountTotal: (profile.craft_count_total || 0) + 1,
  };
}

export async function craftRepairTool(
  client: Client,
  {
    userId,
    guildId,
    recipe,
    tier,
  }: { userId: string; guildId: string; recipe: CraftRecipe; tier: string },
): Promise<CraftResult> {
  const profile = await getOrCreate(client, userId, guildId);

  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, recipe };
  }

  const inc: Record<string, number> = { craft_count_total: 1, [`repair_tools.${tier}`]: 1 };
  applyMaterialCost(inc, recipe.materials);
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: { updatedAt: new Date() } },
  );

  const toolDef: CraftEquipDef =
    ((craft.repairTools || {}) as Record<string, CraftEquipDef>)[tier] || {};
  return {
    ok: true as const,
    recipe,
    type: "repair_tool",
    resultId: tier,
    resultName: toolDef.name || recipe.name,
    resultEmoji: toolDef.emoji || recipe.emoji || "🔧",
    durability: null,
    craftCountTotal: (profile.craft_count_total || 0) + 1,
  };
}

export async function craftFishingNet(
  client: Client,
  { userId, guildId, recipe }: { userId: string; guildId: string; recipe: CraftRecipe },
): Promise<CraftResult> {
  const profile = await getOrCreate(client, userId, guildId);

  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, recipe };
  }

  const cfg = craft.fishingNet || {};
  const usesPerCraft = cfg.usesPerCraft ?? 3;

  const inc: Record<string, number> = {
    craft_count_total: 1,
    fishing_net_uses: usesPerCraft,
  };
  applyMaterialCost(inc, recipe.materials);
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: { updatedAt: new Date() } },
  );

  return {
    ok: true as const,
    recipe,
    type: "fishing_net",
    resultId: "fishing_net",
    resultName: recipe.name,
    resultEmoji: recipe.emoji || "🕸️",
    durability: null,
    craftCountTotal: (profile.craft_count_total || 0) + 1,
    usesAdded: usesPerCraft,
    usesTotal: (profile.fishing_net_uses || 0) + usesPerCraft,
  };
}

export async function craftStoneAppraisalTrigger(
  client: Client,
  {
    userId,
    guildId,
    recipe,
    quality,
    craftAll = false,
  }: {
    userId: string;
    guildId: string;
    recipe: CraftRecipe;
    quality: "high" | "low";
    craftAll?: boolean;
  },
): Promise<CraftResult> {
  const profile = await getOrCreate(client, userId, guildId);

  // craftAll：把現有材料一次換成多顆，最多 maxBatch 顆；否則合成 1 顆。
  const cap = Math.max(1, mining.stoneAppraisal?.maxBatch || 50);
  let times = 1;
  if (craftAll) {
    times = Math.min(maxCraftTimes(profile, recipe), cap);
    if (times < 1) times = 1; // 材料不足時 fall through 到下方 insufficient
  }

  const missing = missingMaterials(profile, recipe, times);
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, recipe };
  }

  const ts = Date.now();
  const inc: Record<string, number> = { craft_count_total: times };
  applyMaterialCost(inc, recipe.materials, times);
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: inc,
      $set: {
        pending_appraisal: { qty: times, ts, quality, synthetic: true },
        updatedAt: new Date(),
      },
    },
  );

  return {
    ok: true as const,
    recipe,
    type: "stone_appraisal_trigger",
    resultId: quality,
    resultName: recipe.name,
    resultEmoji: recipe.emoji || (quality === "high" ? "💎" : "🪨"),
    quality,
    appraiseTs: ts,
    appraiseQty: times,
    craftCountTotal: (profile.craft_count_total || 0) + times,
  };
}

export async function craftAdvancedTrap(
  client: Client,
  { userId, guildId, recipe }: { userId: string; guildId: string; recipe: CraftRecipe },
): Promise<CraftResult> {
  const profile = await getOrCreate(client, userId, guildId);

  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, recipe };
  }

  // advancedTrap 沒有 top-level 的 blocksPerCraft（只有 maxStack 與 tiers），
  // 所以轉換前的 `cfg.blocksPerCraft ?? 4` 一直都取不到值，實際走的是 tier.blocksPerCraft。
  const cfg: { maxStack?: number; blocksPerCraft?: number } = craft.advancedTrap || {};
  const tier = trapTiers.trapTier(recipe.result?.tier);
  const blocksPerCraft = tier.blocksPerCraft ?? cfg.blocksPerCraft ?? 4;
  const maxStack = cfg.maxStack ?? 12;

  // 上限是兩階共用的總次數，否則兩種各囤 12 次等於保護翻倍
  const current = trapTiers.totalTrapUses(profile);
  if (current >= maxStack) {
    return { ok: false as const, reason: "trap_full" as const, current, maxStack, recipe };
  }
  const room = maxStack - current;
  const actualAdd = Math.min(blocksPerCraft, room);

  const inc: Record<string, number> = {
    craft_count_total: 1,
    [tier.field]: actualAdd,
  };
  applyMaterialCost(inc, recipe.materials);
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: { updatedAt: new Date() } },
  );

  return {
    ok: true as const,
    recipe,
    type: "advanced_trap",
    resultId: tier.id,
    resultName: recipe.name,
    resultEmoji: recipe.emoji || tier.emoji || "🪤",
    durability: null,
    blocksAdded: actualAdd,
    blocksAfter: current + actualAdd,
    blocksPerCraft,
    blockChancePct: Math.round((tier.blockChance ?? 1) * 100),
    tierName: tier.name,
    maxStack,
    craftCountTotal: (profile.craft_count_total || 0) + 1,
  };
}

export async function craftTreasureMap(
  client: Client,
  { userId, guildId, recipe }: { userId: string; guildId: string; recipe: CraftRecipe },
): Promise<CraftResult> {
  const profile = await getOrCreate(client, userId, guildId);

  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, recipe };
  }

  const inc: Record<string, number> = { craft_count_total: 1, treasure_maps: 1 };
  applyMaterialCost(inc, recipe.materials);
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: { updatedAt: new Date() } },
  );

  return {
    ok: true as const,
    recipe,
    type: "treasure_map",
    resultId: "treasure_map",
    resultName: recipe.name,
    resultEmoji: recipe.emoji || "🗺️",
    durability: null,
    mapsAfter: (profile.treasure_maps || 0) + 1,
    craftCountTotal: (profile.craft_count_total || 0) + 1,
  };
}

export async function craftOre(
  client: Client,
  { userId, guildId, recipe }: { userId: string; guildId: string; recipe: CraftRecipe },
): Promise<CraftResult> {
  const profile = await getOrCreate(client, userId, guildId);

  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, recipe };
  }

  const oreKey = recipe.result?.id as string;
  const qty = recipe.result?.qty ?? 1;

  // 產出礦石佔背包格。材料若本身也是礦石要扣回來，才是真正的淨增量。
  let delta = qty;
  for (const [mat, need] of Object.entries(recipe.materials || {})) {
    if (ORE_KEYS.includes(mat)) delta -= need;
  }
  const capacity = backpackCapacity(profile, mining);
  const used = backpackUsed(profile);
  if (delta > 0 && used + delta > capacity) {
    return { ok: false as const, reason: "backpack_full" as const, capacity, used, need: delta, recipe };
  }

  const inc: Record<string, number> = { craft_count_total: 1, [`backpack.${oreKey}`]: qty };
  applyMaterialCost(inc, recipe.materials);
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: { updatedAt: new Date() } },
  );

  const oreDef: Partial<OreDef> = (mining.ores as Record<string, OreDef>)[oreKey] || {};
  return {
    ok: true as const,
    recipe,
    type: "ore",
    resultId: oreKey,
    resultName: recipe.name,
    resultEmoji: recipe.emoji || "🔥",
    durability: null,
    oreQty: qty,
    oreName: oreDef.name || oreKey,
    oreEmoji: oreDef.emoji || "",
    craftCountTotal: (profile.craft_count_total || 0) + 1,
  };
}

// 封魔彈藥改成「庫存上限」而非週限：單場魔王本來就只能投 1 個，庫存壓在 1
// 等於「一隻王剛好用得掉一個」——用掉才能再打造，但不會被週次卡住而整週沒得用。
export async function craftSealingAmmo(
  client: Client,
  { userId, guildId, recipe }: { userId: string; guildId: string; recipe: CraftRecipe },
): Promise<CraftResult> {
  const { boss } = require("../../config") as typeof import("../../config");
  const acfg = boss?.sealingAmmo || {};
  const profile = await getOrCreate(client, userId, guildId);

  const maxStock = acfg.maxStock ?? 1;
  if (maxStock > 0 && (profile.sealing_ammo_count || 0) >= maxStock) {
    return { ok: false as const, reason: "stock_limit" as const, maxStock, have: profile.sealing_ammo_count || 0, recipe };
  }

  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) return { ok: false as const, reason: "insufficient" as const, missing, recipe };

  // 逼幣走條件式原子扣款，餘額不足就整筆不動
  const coinCost = acfg.coinCost || 0;
  if (coinCost > 0) {
    const dec = await client.userCoinsCollection.updateOne(
      { userId, guildId, totalCoins: { $gte: coinCost } },
      { $inc: { totalCoins: -coinCost, lifetimeSpent: coinCost }, $set: { updatedAt: new Date() } },
    );
    if (dec.modifiedCount === 0) {
      const doc = await client.userCoinsCollection.findOne({ userId, guildId }).catch(() => null);
      return { ok: false as const, reason: "insufficient_coins" as const, need: coinCost, have: doc?.totalCoins || 0, recipe };
    }
  }

  const inc: Record<string, number> = { craft_count_total: 1, sealing_ammo_count: 1 };
  applyMaterialCost(inc, recipe.materials);
  // 庫存上限的檢查也走條件式原子更新，兩個請求同時進來只有一個會成功。
  // $lt 比不到「欄位不存在」的舊文件，所以要連 $exists: false 一起收。
  const res = await client.miningProfilesCollection.updateOne(
    {
      userId,
      guildId,
      $or: [{ sealing_ammo_count: { $lt: maxStock } }, { sealing_ammo_count: { $exists: false } }],
    },
    { $inc: inc, $set: { updatedAt: new Date() } },
  );
  if (res.modifiedCount === 0) {
    if (coinCost > 0) {
      await client.userCoinsCollection.updateOne(
        { userId, guildId },
        { $inc: { totalCoins: coinCost, lifetimeSpent: -coinCost } },
      ).catch(() => {});
    }
    return { ok: false as const, reason: "stock_limit" as const, maxStock, have: profile.sealing_ammo_count || 0, recipe };
  }

  return {
    ok: true as const,
    recipe,
    type: "sealing_ammo",
    resultId: "sealing_ammo",
    resultName: recipe.name,
    resultEmoji: recipe.emoji || "💥",
    durability: null,
    coinCost,
    ammoAfter: (profile.sealing_ammo_count || 0) + 1,
    craftCountTotal: (profile.craft_count_total || 0) + 1,
  };
}

// 討伐道具：效果與價錢寫在 boss.combatItems，材料寫在配方（與封魔彈藥同一套分工）。
// 庫存上限是「每種道具各自算」，用掉才能補，避免一次囤一整箱把魔王直接炸穿。
// 刻意沒有 export：轉換前的 module.exports 就沒有列它（只由 craftItem 內部派發），
// export 形狀比對會抓到這個差異。
async function craftBossItem(
  client: Client,
  { userId, guildId, recipe }: { userId: string; guildId: string; recipe: CraftRecipe },
): Promise<CraftResult> {
  const bossItems = require("../boss/bossItems") as typeof import("../boss/bossItems");
  const def = bossItems.itemDef(recipe.result?.id);
  if (!def) return { ok: false as const, reason: "no_recipe" as const };

  const profile = await getOrCreate(client, userId, guildId);
  const field = `boss_items.${def.key}`;
  const maxStock = def.maxStock ?? 1;
  const have = bossItems.stockOf(profile, def.key);
  if (maxStock > 0 && have >= maxStock) {
    return { ok: false as const, reason: "stock_limit" as const, maxStock, have, recipe };
  }

  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) return { ok: false as const, reason: "insufficient" as const, missing, recipe };

  const coinCost = def.coinCost || 0;
  if (coinCost > 0) {
    const dec = await client.userCoinsCollection.updateOne(
      { userId, guildId, totalCoins: { $gte: coinCost } },
      { $inc: { totalCoins: -coinCost, lifetimeSpent: coinCost }, $set: { updatedAt: new Date() } },
    );
    if (dec.modifiedCount === 0) {
      const doc = await client.userCoinsCollection.findOne({ userId, guildId }).catch(() => null);
      return { ok: false as const, reason: "insufficient_coins" as const, need: coinCost, have: doc?.totalCoins || 0, recipe };
    }
  }

  const inc: Record<string, number> = { craft_count_total: 1, [field]: 1 };
  applyMaterialCost(inc, recipe.materials);
  const res = await client.miningProfilesCollection.updateOne(
    {
      userId,
      guildId,
      $or: [{ [field]: { $lt: maxStock } }, { [field]: { $exists: false } }],
    },
    { $inc: inc, $set: { updatedAt: new Date() } },
  );
  if (res.modifiedCount === 0) {
    if (coinCost > 0) {
      await client.userCoinsCollection.updateOne(
        { userId, guildId },
        { $inc: { totalCoins: coinCost, lifetimeSpent: -coinCost } },
      ).catch(() => {});
    }
    return { ok: false as const, reason: "stock_limit" as const, maxStock, have, recipe };
  }

  return {
    ok: true as const,
    recipe,
    type: "boss_item",
    resultId: def.key,
    resultName: def.name,
    resultEmoji: def.emoji,
    durability: null,
    coinCost,
    maxStock,
    stockAfter: have + 1,
    craftCountTotal: (profile.craft_count_total || 0) + 1,
  };
}

export async function craftPioneerHammer(
  client: Client,
  { userId, guildId, recipe }: { userId: string; guildId: string; recipe: CraftRecipe },
): Promise<CraftResult> {
  const profile = await getOrCreate(client, userId, guildId);
  if (profile.pioneer_hammer) return { ok: false as const, reason: "already_owned" as const, recipe };

  const missing = missingMaterials(profile, recipe);
  if (missing.length > 0) return { ok: false as const, reason: "insufficient" as const, missing, recipe };

  const inc: Record<string, number> = { craft_count_total: 1 };
  applyMaterialCost(inc, recipe.materials);
  const res = await client.miningProfilesCollection.updateOne(
    { userId, guildId, pioneer_hammer: { $ne: true } },
    { $inc: inc, $set: { pioneer_hammer: true, updatedAt: new Date() } },
  );
  if (res.modifiedCount === 0) return { ok: false as const, reason: "already_owned" as const, recipe };

  return {
    ok: true as const,
    recipe,
    type: "pioneer_hammer",
    resultId: "pioneer_hammer",
    resultName: recipe.name,
    resultEmoji: recipe.emoji || "🔨",
    durability: null,
    craftCountTotal: (profile.craft_count_total || 0) + 1,
  };
}
