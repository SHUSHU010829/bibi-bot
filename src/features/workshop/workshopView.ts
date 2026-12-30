// 工坊統一介面：/裝備 與 /合成 共用，分頁切換 裝備 / 合成 / 修復。
//
// customId 規約：
//   wsTab_<userId>_<tab>            — 切換分頁（tab: equipment / craft / repair）
//   wsCraftSub_<userId>            — 合成分頁的子分類 Select（值為 pickaxe / repair / weapon / shield / fish / misc / farm / boss / event）
//   wsCraft_<userId>_<recipeId>     — 在合成分頁點某配方的「合成」按鈕
//   wsConfirm_<userId>_<recipeId>   — confirm_needed 時的「確認替換」
//   wsCancel_<userId>               — confirm_needed 時的「取消」
// 修復按鈕沿用既有 mining_repair_material_ / mining_repair_weapon_ / mining_repair_rod_

import "colors";
import type { Client } from "discord.js";
import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SectionBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  MessageFlags,
} from "discord.js";

import { mining, craft, dungeon, fishing } from "../../config";
import { getOrCreate } from "../mining/miningProfile";
import { ownedMaterial, materialLabel } from "../mining/craftMaterials";
import { maxCraftTimes, craftRecipes } from "../mining/craftService";
import { playerAtk } from "../mining/dungeonService";
import {
  getPickaxeRepairCost,
  getWeaponRepairCost,
  getRodRepairCost,
  getShieldRepairCost,
  applyRepairDiscount,
  REPAIR_TOOL_TARGETS,
  repairToolTargetEquipped,
} from "../mining/mineService";
import type { RepairToolDef } from "../mining/repairTools";
import { toolEffectText } from "../mining/repairTools";
// 武器 / 盾的中文標籤只有一份：features/dungeon/equipDurabilityView（CLAUDE.md #9）
import { weaponLabel, shieldLabel } from "../dungeon/equipDurabilityView";
import * as buildingService from "../guildClub/buildingService";
import { netEffectText, netUnit } from "../fishing/fishingNet";
import * as trapTiers from "../farm/trapTiers";
import { effectiveMaxOf, bonusSuffix } from "../mining/equipDurability";
import {
  REPAIR_MATERIAL_PREFIX,
  REPAIR_WEAPON_PREFIX,
  REPAIR_ROD_PREFIX,
  REPAIR_SHIELD_PREFIX,
} from "../shop/backpackView";
import type { EquipSlot } from "../mining/equipDurability";
import type { BuildingBuffs } from "../guildClub/buildingService";
import type { MiningProfile } from "../../types/db";
import type { BossItemDef } from "../boss/bossItems";

import type { CraftRecipe } from "../mining/craftService";

type Recipe = CraftRecipe;

/** craftService 的三種「打造被擋下」結果，buildCraftLimitContainer 只讀這幾個欄位 */
interface CraftLimitResult {
  reason: string;
  recipe: Recipe;
  maxStock?: number;
  have?: number;
  need?: number;
}

export const TAB_PREFIX = "wsTab_";
export const CRAFT_SUB_PREFIX = "wsCraftSub_";
export const CRAFT_PREFIX = "wsCraft_";
export const CRAFT_ALL_PREFIX = "wsCraftAll_";
export const CONFIRM_PREFIX = "wsConfirm_";
export const CANCEL_PREFIX = "wsCancel_";
export const REPAIR_TOOL_PREFIX = "wsRepairTool_";
export const REPAIR_TOOL_APPLY_PREFIX = "wsRepairToolApply_";

export const TABS = ["equipment", "craft", "repair"];

export const CRAFT_SUBS = [
  { id: "pickaxe", label: "鎬子", emoji: "⛏️", types: ["pickaxe"] },
  { id: "repair", label: "維修", emoji: "🛠️", types: ["repair_tool"] },
  // 武器與盾牌各自獨立分頁：合計 10 個配方併在一頁會頂破元件上限 40
  { id: "weapon", label: "武器", emoji: "⚔️", types: ["weapon"] },
  { id: "shield", label: "盾牌", emoji: "🛡️", types: ["shield"] },
  { id: "fish", label: "釣魚", emoji: "🎣", types: ["rod", "fishing_net"] },
  { id: "misc", label: "賭石/藏寶", emoji: "🪨", types: ["stone_appraisal_trigger", "treasure_map"] },
  { id: "farm", label: "農場", emoji: "🪤", types: ["advanced_trap", "ore"] },
  { id: "boss", label: "討伐", emoji: "💥", types: ["sealing_ammo", "boss_item"] },
  { id: "event", label: "活動", emoji: "🛤️", types: ["pioneer_hammer"] },
];
export const CRAFT_SUB_IDS = CRAFT_SUBS.map((s) => s.id);

// config 各區塊的裝備定義欄位不盡相同（鎬子有 luckBonus、盾牌有 blockRate），
// 這個檔只讀其中少數幾個，統一用一份選填欄位的形狀，查表時 cast 一次。
interface EquipDefLike {
  name?: string;
  emoji?: string;
  atk?: number;
  def?: number;
  critRate?: number;
  blockRate?: number;
  reflectRate?: number;
  durability?: number;
  luckBonus?: number;
  qtyBonus?: number;
  cdReductionMs?: number;
  cdReductionPct?: number;
  successBonus?: number;
  rareBonus?: number;
  bonusChance?: number;
  duraPct?: number;
  maxDelta?: number;
}
type DefMap = Record<string, EquipDefLike>;
const pickaxeDefs = (mining?.pickaxes || {}) as unknown as DefMap;
const rodDefs = (fishing?.rods || {}) as unknown as DefMap;
const weaponDefs = (dungeon?.weapons || {}) as unknown as DefMap;
const shieldDefs = (dungeon?.shields || {}) as unknown as DefMap;
const repairToolDefs: Record<string, RepairToolDef> = craft?.repairTools || {};
const oreDefs = (mining?.ores || {}) as unknown as DefMap;

function pickaxeLabel(key: string): string {
  const def = pickaxeDefs[key] || {};
  return `${def.emoji || "⛏️"} ${def.name || key}`;
}
// 鎬子的 CD 減免有固定分鐘與比例兩段（比例是在固定扣完後才乘），兩段都要寫給玩家看
function pickaxeCdText(def: { cdReductionMs?: number; cdReductionPct?: number }): string {
  const min = Math.round((def.cdReductionMs || 0) / 60000);
  const pct = def.cdReductionPct || 0;
  return pct > 0 ? `CD -${min} 分後再 -${pct}%` : `CD -${min} 分`;
}
function rodLabel(key: string): string {
  const def = rodDefs[key] || {};
  return `${def.emoji || "🎣"} ${def.name || key}`;
}

// 維修工具用 Select 而非每階一個 Section+按鈕：6 階原本要 20 個元件，
// 修復分頁實測已到 37/40，再加一階就爆掉。Select 固定 2 個元件、可放 25 個選項。
function repairToolSelect(
  userId: string,
  ownedTiers: Array<[string, RepairToolDef]>,
  tools: Record<string, number>,
): ActionRowBuilder<StringSelectMenuBuilder> {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`${REPAIR_TOOL_PREFIX}${userId}`)
      .setPlaceholder("選一張維修工具使用")
      .addOptions(
        ownedTiers.map(([tier, def]) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`${def.name} ×${tools[tier] || 0}`)
            .setValue(tier)
            .setDescription(toolEffectText(def))
            .setEmoji(def.emoji || "🔧"),
        ),
      ),
  );
}


const equippedLabel = (profile: MiningProfile, target: EquipSlot): string => {
  if (target === "pickaxe") return pickaxeLabel(profile.pickaxe);
  if (target === "weapon") return weaponLabel(profile.weapon);
  if (target === "shield") return shieldLabel(profile.shield);
  return rodLabel(profile.fishing_rod);
};

// 維修工具第二段：選完工具後跳這張面板挑要修哪件裝備。
// 不做成「工具 × 裝備」的 24 個 Select 選項，避免選單變成一面牆。
export function buildRepairToolTargetPanel({
  userId,
  tier,
  def,
  profile,
}: {
  userId: string;
  tier: string;
  def: RepairToolDef;
  profile: MiningProfile;
}): ContainerBuilder {
  const c = new ContainerBuilder()
    .setAccentColor(0x16a085)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${def.emoji || "🔧"} ${def.name}\n${toolEffectText(def)}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder());

  const rows: string[] = [];
  const row = new ActionRowBuilder<ButtonBuilder>();
  for (const [target, spec] of Object.entries(REPAIR_TOOL_TARGETS) as Array<
    [EquipSlot, (typeof REPAIR_TOOL_TARGETS)[EquipSlot]]
  >) {
    const equipped = repairToolTargetEquipped(profile, target);
    const curMax = profile[spec.maxField] || 0;
    const maxDelta = def.maxDelta || 0;
    const blocked = equipped && maxDelta < 0 && curMax + maxDelta < 10;
    rows.push(
      equipped
        ? `${spec.emoji} **${spec.label}**：${equippedLabel(profile, target)}（耐久 ${profile[spec.duraField] ?? "—"}/${curMax}）`
          + (blocked ? `　-# 上限會降到 ${curMax + maxDelta}，低於 10 不可用` : "")
        : `${spec.emoji} **${spec.label}**：未裝備`,
    );
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`${REPAIR_TOOL_APPLY_PREFIX}${userId}_${tier}_${target}`)
        .setLabel(spec.label)
        .setEmoji(spec.emoji)
        .setStyle(ButtonStyle.Primary)
        .setDisabled(!equipped || blocked),
    );
  }
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(rows.join("\n")));
  c.addActionRowComponents(row);
  c.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("-# 選一件裝備使用這張工具；用掉後不可撤回"),
  );
  return c;
}

// 分類用 Select 而非一排按鈕：按鈕版每個分頁要 1 顆（分頁數 >5 還得多一個 ActionRow），
// 在元件上限 40 之下會擠掉配方；Select 固定只花 2 個元件。
function craftSubSelect(userId: string, currentSub: string): ActionRowBuilder<StringSelectMenuBuilder> {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`${CRAFT_SUB_PREFIX}${userId}`)
      .setPlaceholder("選擇合成分類")
      .addOptions(
        CRAFT_SUBS.map((sub) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(sub.label)
            .setValue(sub.id)
            .setEmoji(sub.emoji)
            .setDefault(currentSub === sub.id),
        ),
      ),
  );
}

function tabRow(userId: string, current: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${TAB_PREFIX}${userId}_equipment`)
      .setLabel("裝備")
      .setEmoji("🛡️")
      .setStyle(current === "equipment" ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(current === "equipment"),
    new ButtonBuilder()
      .setCustomId(`${TAB_PREFIX}${userId}_craft`)
      .setLabel("合成")
      .setEmoji("🔨")
      .setStyle(current === "craft" ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(current === "craft"),
    new ButtonBuilder()
      .setCustomId(`${TAB_PREFIX}${userId}_repair`)
      .setLabel("修復")
      .setEmoji("🔧")
      .setStyle(current === "repair" ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(current === "repair"),
  );
}

function formatCostInline(profile: MiningProfile, cost?: Record<string, number>): string {
  if (!cost) return "";
  return Object.entries(cost)
    .map(([mat, qty]) => {
      const have = ownedMaterial(profile, mat);
      const mark = have >= qty ? "✅" : "❌";
      return `${materialLabel(mat)}×${qty}（有 ${have}）${mark}`;
    })
    .join("、");
}

// ─── 裝備分頁 ────────────────────────────────────────────────────────────────
function buildEquipmentTab(
  container: ContainerBuilder,
  {
    userId,
    displayName,
    profile,
    equipMaxPct = 0,
  }: { userId: string; displayName: string; profile: MiningProfile; equipMaxPct?: number },
): void {
  const effMaxOf = (slot: EquipSlot) => effectiveMaxOf(profile, slot, equipMaxPct);
  container
    .setAccentColor(0x95a5a6)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🛠️ ${displayName} 的工坊\n### 🛡️ 目前裝備`),
    );

  const pdef = pickaxeDefs[profile.pickaxe] || pickaxeDefs.wood;
  const pickDurability =
    profile.pickaxe === "wood" || profile.pickaxe_durability == null
      ? "永久"
      : `${profile.pickaxe_durability}/${effMaxOf("pickaxe") ?? "?"} 次${bonusSuffix(profile, "pickaxe")}`;
  const luckPct = Math.round((pdef.luckBonus || 0) * 100);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `⛏️ **鎬子**：${pickaxeLabel(profile.pickaxe)}（耐久 ${pickDurability}）\n` +
        `-# luck +${luckPct}% ・ ${pickaxeCdText(pdef)} ・ 數量 +${pdef.qtyBonus || 0}`,
    ),
  );

  const wKey = profile.weapon || "fist";
  const wdef = weaponDefs[wKey] || {};
  const weaponEffMax = effMaxOf("weapon");
  const weaponDurability =
    wKey === "fist" || profile.weapon_durability == null
      ? "永久"
      : `${profile.weapon_durability}/${weaponEffMax ?? "?"} 次${bonusSuffix(profile, "weapon")}`;
  const critPct = Math.round((wdef.critRate || 0) * 100);
  const atk = playerAtk(profile);
  const weaponNote = wKey === "fist" ? "（赤手戰勝率極低，先合成一把劍！）" : "";
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `⚔️ **武器**：${weaponLabel(wKey)}（耐久 ${weaponDurability}）${weaponNote}\n` +
        `-# 戰鬥力 **${atk}**` +
        (wdef.def ? ` ・ 🛡️ DEF ${wdef.def}` : "") +
        (critPct > 0 ? ` ・ ⚡ 暴擊 ${critPct}%` : ""),
    ),
  );

  // Phase H+ 盾牌
  const sKey = profile.shield;
  if (sKey) {
    const sdef = shieldDefs[sKey] || {};
    const shieldDurability =
      profile.shield_durability == null
        ? "—"
        : `${profile.shield_durability}/${effMaxOf("shield") ?? "?"} 次${bonusSuffix(profile, "shield")}`;
    const blockPct = Math.round((sdef.blockRate || 0) * 100);
    const refPct = Math.round((sdef.reflectRate || 0) * 100);
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `🛡️ **盾**：${sdef.emoji || "🛡️"} ${sdef.name || sKey}（耐久 ${shieldDurability}）\n` +
          `-# DEF +${sdef.def || 0} ・ 格擋 ${blockPct}%` +
          (refPct > 0 ? ` ・ 反射 ${refPct}%` : ""),
      ),
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `🛡️ **盾**：—\n-# 還沒裝盾。Lv.5 起可到「合成 → 武器/盾」打一面 🪨 鐵盾（DEF +10、格擋 25%）`,
      ),
    );
  }

  const rodKey = profile.fishing_rod || "bamboo";
  const rdef = rodDefs[rodKey] || {};
  const rodDurability =
    rodKey === "bamboo" || profile.rod_durability == null
      ? "永久"
      : `${profile.rod_durability}/${effMaxOf("rod") ?? "?"} 次${bonusSuffix(profile, "rod")}`;
  const rodSuccessPct = Math.round((rdef.successBonus || 0) * 100);
  const rodCdReduceMin = Math.round((rdef.cdReductionMs || 0) / 60000);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `🪝 **釣竿**：${rodLabel(rodKey)}（耐久 ${rodDurability}）\n` +
        `-# 成功率 +${rodSuccessPct}% ・ 稀有度 +${rdef.rareBonus || 0} ・ CD -${rodCdReduceMin} 分 ・ 數量 +${rdef.qtyBonus || 0} ・ 豐收 ${Math.round((rdef.bonusChance || 0) * 100)}%`,
    ),
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`✨ 傳說素材碎片：**${profile.legendary_fragments || 0}**`),
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 切到「合成」打造新裝備、「修復」補耐久；裝備耐久 0 會自動退回基礎裝備",
    ),
  );
}

// ─── 合成分頁 ────────────────────────────────────────────────────────────────
// 組一個配方的說明文字（材料盤點 + 屬性／效果），合成與合成全部共用。
function recipeBodyText(
  recipe: Recipe,
  profile: MiningProfile,
  type?: string,
): { body: string; craftable: boolean } {
    const matParts = Object.entries(recipe.materials || {}).map(([mat, need]) => {
      const have = ownedMaterial(profile, mat);
      const ok = have >= need;
      return `${ok ? "✅" : "❌"} ${materialLabel(mat)} ${have}/${need}`;
    });
    const craftable = Object.entries(recipe.materials || {}).every(
      ([mat, need]) => ownedMaterial(profile, mat) >= need,
    );
    const resultId = recipe.result?.id || "";
    let propLine = "";
    if (type === "repair_tool") {
      const tdef = repairToolDefs[resultId] || {};
      const deltaTxt = tdef.maxDelta === 0
        ? "max 不變"
        : (tdef.maxDelta ?? 0) > 0
          ? `max +${tdef.maxDelta}`
          : `max ${tdef.maxDelta}`;
      propLine = `效果：+${Math.round((tdef.duraPct || 0) * 100)}% 耐久 ・ ${deltaTxt} ・ 鎬/劍/盾/釣竿通用`;
    } else if (type === "fishing_net") {
      const fcfg = craft?.fishingNet || {};
      propLine = `效果：${netEffectText()} ・ 可用 ${fcfg.usesPerCraft || 3} ${netUnit()}`;
    } else if (type === "stone_appraisal_trigger") {
      const q = recipe.result?.quality;
      propLine = q === "high"
        ? "效果：觸發優質賭石（diamond 5%、gold 11%，期望 EV ≈ 82 幣 / 顆）"
        : "效果：觸發劣質賭石（與普通賭石同表，期望 EV ≈ 50 幣 / 顆）";
    } else if (type === "advanced_trap") {
      const t = trapTiers.trapTier(recipe.result?.tier);
      const pct = Math.round((t.blockChance ?? 1) * 100);
      const rate = pct >= 100 ? "**必定抵擋**" : `**${pct}% 抵擋**（會失效）`;
      propLine =
        `效果：+${t.blocksPerCraft || 4} 次被動抵擋，${rate}`
        + `・期望擋下 ${((t.blocksPerCraft || 4) * (t.blockChance ?? 1)).toFixed(1)} 次（共用上限 ${trapTiers.maxStack()}）`
        + `・每次擋下拿打贏逼幣的 ${Math.round((t.rewardPct ?? 0) * 100)}%`;
    } else if (type === "treasure_map") {
      propLine = `效果：合成 1 張藏寶圖，到 /背包 「探險道具」按「使用 1 張」撕開，或附在自己開的遠征`;
    } else if (type === "sealing_ammo") {
      const acfg = require("../../config").boss?.sealingAmmo || {};
      propLine = `效果：魔王戰攻擊次數 +${acfg.attackLimitBonus || 0}・世界王傷害 +${acfg.bossDamagePct || 0}%（另需 ${(acfg.coinCost || 0).toLocaleString()} 逼幣）`;
    } else if (type === "boss_item") {
      const bossItems = require("../boss/bossItems");
      const idef = bossItems.itemDef(recipe.result?.id) || {};
      const effect = bossItems.effectLabel(idef);
      const extra = effect ? `・並讓魔王陷入 ${effect}，${bossItems.NO_STACK_HINT}` : "";
      propLine =
        `效果：魔王戰使用，立刻造成魔王 **${bossItems.damageLabel(idef)}**${extra}`
        + `・單場最多 ${idef.perBossUses ?? 1} 個・庫存上限 ${idef.maxStock ?? 1} 個`
        + `（另需 ${(idef.coinCost || 0).toLocaleString()} 逼幣）`;
    } else if (type === "pioneer_hammer") {
      propLine = `效果：解鎖全服共建活動的投入資格（非消耗品，持有一把即可）`;
    } else if (type === "ore") {
      const odef = oreDefs[resultId] || {};
      const oqty = recipe.result?.qty ?? 1;
      propLine = `效果：產出 ${odef.emoji || ""} ${odef.name || resultId} ×${oqty}（佔背包格）`;
    } else if (type === "weapon") {
      const wdef = weaponDefs[resultId] || {};
      const totalAtk = (dungeon?.baseAtk ?? 20) + (wdef.atk || 0);
      const critPct = Math.round((wdef.critRate || 0) * 100);
      const defAttr = wdef.def ? ` ・ 🛡️ DEF ${wdef.def}` : "";
      propLine =
        `屬性：⚔️ 戰鬥力 ${totalAtk}${defAttr}` +
        (critPct > 0 ? ` ・ ⚡ 暴擊 ${critPct}%` : "") +
        ` ・ 耐久 ${wdef.durability ?? "永久"}`;
    } else if (type === "shield") {
      const sdef = shieldDefs[resultId] || {};
      const blockPct = Math.round((sdef.blockRate || 0) * 100);
      const refPct = Math.round((sdef.reflectRate || 0) * 100);
      propLine =
        `屬性：🛡️ DEF +${sdef.def || 0} ・ 格擋 ${blockPct}%` +
        (refPct > 0 ? ` ・ 反射 ${refPct}%` : "") +
        ` ・ 耐久 ${sdef.durability ?? "永久"}`;
    } else if (type === "rod") {
      const rdef = rodDefs[resultId] || {};
      propLine =
        `屬性：成功率 +${Math.round((rdef.successBonus || 0) * 100)}% ・ ` +
        `稀有度 +${rdef.rareBonus || 0} ・ CD -${Math.round((rdef.cdReductionMs || 0) / 60000)} 分 ・ ` +
        `數量 +${rdef.qtyBonus || 0} ・ 豐收 ${Math.round((rdef.bonusChance || 0) * 100)}% ・ 耐久 ${rdef.durability ?? "永久"}`;
    } else {
      const pdef = pickaxeDefs[resultId] || {};
      propLine =
        `屬性：luck +${Math.round((pdef.luckBonus || 0) * 100)}% ・ ` +
        `${pickaxeCdText(pdef)} ・ ` +
        `數量 +${pdef.qtyBonus || 0} ・ 耐久 ${pdef.durability ?? "永久"}`;
    }

    const body =
      `**${recipe.name}${craftable ? "（可合成）" : ""}**\n` +
      matParts.join("\n") +
      `\n-# ${propLine}`;
    return { body, craftable };
}

function craftableSection(
  container: ContainerBuilder,
  recipes: Recipe[],
  profile: MiningProfile,
  type: string | undefined,
  userId: string,
): void {
  for (const recipe of recipes) {
    const { body, craftable } = recipeBodyText(recipe, profile, type);
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(`${CRAFT_PREFIX}${userId}_${recipe.id}`)
            .setLabel("合成")
            .setEmoji("🔨")
            .setStyle(craftable ? ButtonStyle.Success : ButtonStyle.Secondary)
            .setDisabled(!craftable),
        ),
    );
  }
}

// 賭石碎石回收專用：每個配方一段文字 + 一排「合成（1 顆）／合成全部（N 顆）」按鈕。
function appraisalCraftSection(
  container: ContainerBuilder,
  recipes: Recipe[],
  profile: MiningProfile,
  userId: string,
): void {
  const cap = Math.max(1, mining?.stoneAppraisal?.maxBatch || 50);
  for (const recipe of recipes) {
    const { body, craftable } = recipeBodyText(recipe, profile, "stone_appraisal_trigger");
    const maxTimes = Math.min(maxCraftTimes(profile, recipe), cap);
    container
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`${CRAFT_PREFIX}${userId}_${recipe.id}`)
            .setLabel("合成 1 顆")
            .setEmoji("🔨")
            .setStyle(craftable ? ButtonStyle.Success : ButtonStyle.Secondary)
            .setDisabled(!craftable),
          new ButtonBuilder()
            .setCustomId(`${CRAFT_ALL_PREFIX}${userId}_${recipe.id}`)
            .setLabel(maxTimes > 1 ? `合成全部（${maxTimes} 顆）` : "合成全部")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(maxTimes <= 1),
        ),
      );
  }
}

function buildCraftTab(
  container: ContainerBuilder,
  {
    userId,
    displayName,
    profile,
    craftSub,
  }: { userId: string; displayName: string; profile: MiningProfile; craftSub: string },
): void {
  if (!CRAFT_SUB_IDS.includes(craftSub)) craftSub = "pickaxe";

  container
    .setAccentColor(0x9b59b6)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🛠️ ${displayName} 的工坊\n### 🔨 合成`),
    )
    .addActionRowComponents(craftSubSelect(userId, craftSub))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 點配方右側「合成」即可打造；舊裝備若仍有耐久會跳出二次確認`,
      ),
    );

  const recipes = craftRecipes();
  const pickaxes = recipes.filter((r) => (r.result?.type || "pickaxe") === "pickaxe");
  const weapons = recipes.filter((r) => r.result?.type === "weapon");
  const shields = recipes.filter((r) => r.result?.type === "shield");
  const rods = recipes.filter((r) => r.result?.type === "rod");
  const repairTools = recipes.filter((r) => r.result?.type === "repair_tool");
  const consumables = recipes.filter((r) => r.result?.type === "fishing_net");
  const appraisalTriggers = recipes.filter((r) => r.result?.type === "stone_appraisal_trigger");
  const farmTools = recipes.filter((r) => r.result?.type === "advanced_trap");
  const treasureMaps = recipes.filter((r) => r.result?.type === "treasure_map");
  const oreRecycles = recipes.filter((r) => r.result?.type === "ore");
  const eventTools = recipes.filter((r) => r.result?.type === "pioneer_hammer");
  const bossAmmo = recipes.filter((r) => r.result?.type === "sealing_ammo");
  const bossCombatItems = recipes.filter((r) => r.result?.type === "boss_item");

  if (craftSub === "pickaxe") {
    if (pickaxes.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent("### ⛏️ 鎬子（採集）"));
      craftableSection(container, pickaxes, profile, "pickaxe", userId);
    }
  } else if (craftSub === "repair") {
    if (repairTools.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "### 🛠️ 維修工具（消耗品）\n-# 合成完到「修復」分頁使用，可堆疊持有",
          ),
        );
      craftableSection(container, repairTools, profile, "repair_tool", userId);
    }
  } else if (craftSub === "weapon") {
    if (weapons.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent("### ⚔️ 武器（戰鬥）"));
      craftableSection(container, weapons, profile, "weapon", userId);
    }
  } else if (craftSub === "shield") {
    if (shields.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "### 🛡️ 盾牌（地下城戰鬥）\n-# 盾本身不扣耐久，戰鬥觸發格擋 / 反射才磨損；歸零仍可裝備但所有判定失效",
          ),
        );
      craftableSection(container, shields, profile, "shield", userId);
    }
  } else if (craftSub === "fish") {
    if (rods.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent("### 🎣 釣竿（釣魚）"));
      craftableSection(container, rods, profile, "rod", userId);
    }
    if (consumables.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "### 🕸️ 釣魚消耗品\n-# 合成後 buff 自動生效，於 /釣魚 自動套用",
          ),
        );
      craftableSection(container, consumables, profile, "fishing_net", userId);
    }
  } else if (craftSub === "misc") {
    if (appraisalTriggers.length) {
      const shardCount = (profile.backpack || {}).stone_shard || 0;
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### <:crack_stone:1516055109199597708> 賭石碎石回收（持有碎石 **${shardCount}**）\n-# 「合成全部」把現有碎石一次換成多顆賭石；合成完 10 分鐘內按「立刻賭石」一次開出，過期就失效`,
          ),
        );
      appraisalCraftSection(container, appraisalTriggers, profile, userId);
    }
    if (treasureMaps.length) {
      const fragCount = profile.treasure_map_fragments || 0;
      const mapCount = profile.treasure_maps || 0;
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### 🗺️ 藏寶圖（持有碎片 **${fragCount}** ・ 完整圖 **${mapCount}**）\n-# 合成完到 /背包「探險道具」按「使用 1 張」撕開，可能找到金幣、體力藥水、寶箱怪、或一張惡作劇紙條`,
          ),
        );
      craftableSection(container, treasureMaps, profile, "treasure_map", userId);
    }
  } else if (craftSub === "farm") {
    const fragCount = profile.broken_trap_fragments || 0;
    if (farmTools.length) {
      const usesNow = trapTiers.totalTrapUses(profile);
      const cap = trapTiers.maxStack();
      const held = trapTiers.describeHoldings(profile);
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### 🪤 農場防護（持有破損陷阱碎片 **${fragCount}**，目前保護 ${usesNow} / ${cap} 次）\n`
              + (held.length ? `-# 持有：${held.join("・")}\n` : "")
              + `-# 🪤 簡易陷阱（鐵礦 ×20）好取得但 **70% 抵擋**；⚙️ 高級陷阱（碎片 ×5）**必定抵擋**\n`
              + `-# 抵擋時先消耗簡易的，把高級的留到後面；兩階共用 ${cap} 次上限`,
          ),
        );
      craftableSection(container, farmTools, profile, "advanced_trap", userId);
    }
    if (oreRecycles.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### 🔥 碎片熔煉（持有破損陷阱碎片 **${fragCount}**）\n-# 用不完的碎片可以熔回鐵料。熔煉有損耗，直接打造陷阱還是比較划算`,
          ),
        );
      craftableSection(container, oreRecycles, profile, "ore", userId);
    }
  } else if (craftSub === "event") {
    if (eventTools.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            profile.pioneer_hammer
              ? `### 🛤️ 世界主線活動\n✅ 你已經有 **拓荒錘**，可以到 \`/世界事件\` 對進度條投入資源`
              : `### 🛤️ 世界主線活動\n-# 打造拓荒錘才能參與全服共建。非消耗品，一把用到底`,
          ),
        );
      craftableSection(container, eventTools, profile, "pioneer_hammer", userId);
    }
  } else if (craftSub === "boss") {
    if (bossAmmo.length) {
      const acfg = require("../../config").boss?.sealingAmmo || {};
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### 💥 封魔彈藥（持有 **${profile.sealing_ammo_count || 0}**）\n`
              + `-# 以魔制魔的消耗品，魔王戰用。庫存上限 ${acfg.maxStock ?? 1} 個（一隻魔王用得掉一個），另需 ${(acfg.coinCost || 0).toLocaleString()} 逼幣\n`
              + `-# 效果：該場魔王戰攻擊次數 +${acfg.attackLimitBonus || 0}、世界王傷害 +${acfg.bossDamagePct || 0}%（單場限用 1 個）\n`
              + `-# 用法：魔王在場時到 \`/魔王 戰況\` 按「💥 封魔彈藥」投入；做好的不會過期，用掉才能再做下一個`,
          ),
        );
      craftableSection(container, bossAmmo, profile, "sealing_ammo", userId);
    }
    if (bossCombatItems.length) {
      const bossItems = require("../boss/bossItems");
      const owned = bossItems
        .itemList()
        .map((d: BossItemDef) => `${d.emoji} ${d.name} **${bossItems.stockOf(profile, d.key)}**`)
        .join("・");
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### 🎒 討伐道具（${owned}）\n`
              + `-# 直接砸在魔王臉上的消耗品：傷害算進你的傷害排行，不消耗出刀次數與體力\n`
              + `-# 用法：魔王在場時 \`/魔王 道具\`（或戰況面板的「🎒 討伐道具」）選一個丟出去`,
          ),
        );
      craftableSection(container, bossCombatItems, profile, "boss_item", userId);
    }
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 礦石來自 /挖礦，魚來自 /釣魚，✨ 傳說素材碎片來自 /地下城 / BOSS",
    ),
  );
}

// ─── 修復分頁 ────────────────────────────────────────────────────────────────
function buildRepairTab(
  container: ContainerBuilder,
  {
    userId,
    displayName,
    profile,
    repairDiscountPct = 0,
    equipMaxPct = 0,
  }: {
    userId: string;
    displayName: string;
    profile: MiningProfile;
    repairDiscountPct?: number;
    equipMaxPct?: number;
  },
): void {
  const effMaxOf = (slot: EquipSlot) => effectiveMaxOf(profile, slot, equipMaxPct);
  container
    .setAccentColor(0x16a085)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🛠️ ${displayName} 的工坊\n### 🔧 修復`),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 用礦石／魚補滿耐久，不扣上限（鎬子・武器・盾牌・釣竿）；點右側按鈕直接修`,
      ),
    );

  // 鎬子
  {
    const cost = applyRepairDiscount(getPickaxeRepairCost(profile), repairDiscountPct);
    const can =
      cost !== null &&
      profile.pickaxe !== "wood" &&
      typeof profile.pickaxe_durability === "number" &&
      typeof profile.pickaxe_max_durability === "number" &&
      profile.pickaxe_durability < (effMaxOf("pickaxe") || 0);
    const dura =
      profile.pickaxe === "wood" || profile.pickaxe_durability == null
        ? "永久"
        : `${profile.pickaxe_durability}/${effMaxOf("pickaxe") ?? "?"} 次`;
    const body = profile.pickaxe === "wood"
      ? `⛏️ **鎬子**：木鎬（不需修復）`
      : cost
        ? `⛏️ **鎬子**：${pickaxeLabel(profile.pickaxe)}（耐久 ${dura}）\n🛠️ 消耗：${formatCostInline(profile, cost)}`
        : `⛏️ **鎬子**：${pickaxeLabel(profile.pickaxe)}（耐久 ${dura}）\n-# 無修復配方`;
    if (cost && profile.pickaxe !== "wood") {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
          .setButtonAccessory(
            new ButtonBuilder()
              .setCustomId(`${REPAIR_MATERIAL_PREFIX}${userId}`)
              .setLabel("修復")
              .setEmoji("🛠️")
              .setStyle(ButtonStyle.Primary)
              .setDisabled(!can),
          ),
      );
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
    }
  }

  // 武器
  {
    const cost = applyRepairDiscount(getWeaponRepairCost(profile), repairDiscountPct);
    const wKey = profile.weapon || "fist";
    const weaponEffMax = effMaxOf("weapon");
    const can =
      cost !== null &&
      wKey !== "fist" &&
      typeof profile.weapon_durability === "number" &&
      typeof weaponEffMax === "number" &&
      profile.weapon_durability < weaponEffMax;
    const dura =
      wKey === "fist" || profile.weapon_durability == null
        ? "永久"
        : `${profile.weapon_durability}/${weaponEffMax ?? "?"} 次`;
    const body = wKey === "fist"
      ? `⚔️ **武器**：拳頭（不需修復）`
      : cost
        ? `⚔️ **武器**：${weaponLabel(wKey)}（耐久 ${dura}）\n🛠️ 消耗：${formatCostInline(profile, cost)}`
        : `⚔️ **武器**：${weaponLabel(wKey)}（耐久 ${dura}）\n-# 無修復配方`;
    if (cost && wKey !== "fist") {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
          .setButtonAccessory(
            new ButtonBuilder()
              .setCustomId(`${REPAIR_WEAPON_PREFIX}${userId}`)
              .setLabel("修復")
              .setEmoji("🛠️")
              .setStyle(ButtonStyle.Primary)
              .setDisabled(!can),
          ),
      );
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
    }
  }

  // 盾牌
  {
    const sKey = profile.shield;
    if (!sKey) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🛡️ **盾**：—\n-# 還沒裝盾。先到「合成 → 盾牌」打一面盾再回來修。`,
        ),
      );
    } else {
      const sdef = shieldDefs[sKey] || {};
      const cost = applyRepairDiscount(getShieldRepairCost(profile), repairDiscountPct);
      const can =
        cost !== null &&
        typeof profile.shield_durability === "number" &&
        typeof profile.shield_max_durability === "number" &&
        profile.shield_durability < (effMaxOf("shield") || 0);
      const dura =
        profile.shield_durability == null
          ? "—"
          : `${profile.shield_durability}/${effMaxOf("shield") ?? "?"} 次`;
      const label = `${sdef.emoji || "🛡️"} ${sdef.name || sKey}`;
      const body = cost
        ? `🛡️ **盾**：${label}（耐久 ${dura}）\n🛠️ 消耗：${formatCostInline(profile, cost)}`
        : `🛡️ **盾**：${label}（耐久 ${dura}）\n-# 無修復配方`;
      if (cost) {
        container.addSectionComponents(
          new SectionBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
            .setButtonAccessory(
              new ButtonBuilder()
                .setCustomId(`${REPAIR_SHIELD_PREFIX}${userId}`)
                .setLabel("修復")
                .setEmoji("🛠️")
                .setStyle(ButtonStyle.Primary)
                .setDisabled(!can),
            ),
        );
      } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
      }
    }
  }

  // 釣竿
  {
    const cost = applyRepairDiscount(getRodRepairCost(profile), repairDiscountPct);
    const rKey = profile.fishing_rod || "bamboo";
    const can =
      cost !== null &&
      rKey !== "bamboo" &&
      typeof profile.rod_durability === "number" &&
      typeof profile.rod_max_durability === "number" &&
      profile.rod_durability < (effMaxOf("rod") || 0);
    const dura =
      rKey === "bamboo" || profile.rod_durability == null
        ? "永久"
        : `${profile.rod_durability}/${effMaxOf("rod") ?? "?"} 次`;
    const body = rKey === "bamboo"
      ? `🪝 **釣竿**：竹竿（不需修復）`
      : cost
        ? `🪝 **釣竿**：${rodLabel(rKey)}（耐久 ${dura}）\n🛠️ 消耗：${formatCostInline(profile, cost)}`
        : `🪝 **釣竿**：${rodLabel(rKey)}（耐久 ${dura}）\n-# 無修復配方`;
    if (cost && rKey !== "bamboo") {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
          .setButtonAccessory(
            new ButtonBuilder()
              .setCustomId(`${REPAIR_ROD_PREFIX}${userId}`)
              .setLabel("修復")
              .setEmoji("🛠️")
              .setStyle(ButtonStyle.Primary)
              .setDisabled(!can),
          ),
      );
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
    }
  }

  // 維修工具（消耗品，僅對鎬子）
  const tools = (profile.repair_tools || {}) as Record<string, number>;
  const ownedTiers = Object.entries(repairToolDefs)
    .filter(([tier]) => (tools[tier] || 0) > 0);
  const anyTargetEquipped = (Object.keys(REPAIR_TOOL_TARGETS) as EquipSlot[]).some((t) =>
    repairToolTargetEquipped(profile, t),
  );
  if (ownedTiers.length > 0 && anyTargetEquipped) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### 🛠️ 維修工具（消耗品）\n-# 鎬子・武器・盾牌・釣竿都能用，不吃背包材料；每張會依階級調整該裝備的耐久上限\n-# 調整量會累積下來，升級或更換裝備時一併帶走（傳說 +2 疊幾張就留幾點）`,
        ),
      );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        ownedTiers
          .map(([tier, def]) => `${def.emoji || "🔧"} **${def.name}** ×${tools[tier]}　-# ${toolEffectText(def)}`)
          .join("\n"),
      ),
    );
    container.addActionRowComponents(repairToolSelect(userId, ownedTiers, tools));
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 還沒有維修工具？切到「合成」分頁打造，鐵製便宜、傳說 max +2（走升級配方保留，重新打造歸零）",
    ),
  );
}

// ─── 主入口 ──────────────────────────────────────────────────────────────────
export async function buildView(
  client: Client,
  {
    userId,
    guildId,
    displayName,
    tab = "equipment",
    craftSub = "pickaxe",
  }: {
    userId: string;
    guildId: string;
    displayName: string;
    tab?: string;
    craftSub?: string;
  },
) {
  if (!TABS.includes(tab)) tab = "equipment";
  const profile = await getOrCreate(client, userId, guildId);
  const guildBuffs = await buildingService
    .getMemberBuildingBuffs(client, userId, guildId)
    .catch(() => ({}) as BuildingBuffs);
  const repairDiscountPct = guildBuffs.equipment_repair_discount_pct || 0;
  const equipMaxPct = guildBuffs.equipment_max_durability_pct || 0;

  const container = new ContainerBuilder();
  container.addActionRowComponents(tabRow(userId, tab));
  container.addSeparatorComponents(new SeparatorBuilder());

  if (tab === "equipment") buildEquipmentTab(container, { userId, displayName, profile, equipMaxPct });
  else if (tab === "craft") buildCraftTab(container, { userId, displayName, profile, craftSub });
  else if (tab === "repair") buildRepairTab(container, { userId, displayName, profile, repairDiscountPct, equipMaxPct });

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  };
}

// 封魔彈藥 / 拓荒錘 的專屬失敗：庫存已滿、逼幣不足、已持有。
// 庫存滿了的下一步：彈藥與討伐道具的「用掉才能再做」講法不同，各講各的。
function stockLimitHint(result: CraftLimitResult): string {
  if (result.recipe?.result?.type === "boss_item") {
    const bossItems = require("../boss/bossItems");
    const def = bossItems.itemDef(result.recipe.result.id);
    return `魔王在場時到 \`/魔王 道具\` 丟出去（單場最多 ${def?.perBossUses ?? 1} 個），用掉才能再補庫存`;
  }
  return "一隻魔王只能投 1 個——投進場上的魔王用掉後就能再打造一個";
}

export function buildCraftLimitContainer(result: CraftLimitResult): ContainerBuilder {
  if (result.reason === "stock_limit") {
    return new ContainerBuilder()
      .setAccentColor(0xe67e22)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# 🎒 ${result.recipe.name} 庫存已滿`),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${result.recipe.name}** 最多同時持有 **${result.maxStock}** 個，你手上已經有 **${result.have}** 個。`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# ${stockLimitHint(result)}`),
      );
  }
  if (result.reason === "insufficient_coins") {
    const need = result.need || 0;
    const have = result.have || 0;
    return new ContainerBuilder()
      .setAccentColor(0xe74c3c)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# 💸 逼幣不足`))
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `打造 **${result.recipe.name}** 除了材料還要 **${need.toLocaleString()}** 逼幣\n你目前有 **${have.toLocaleString()}** 逼幣，還缺 **${(need - have).toLocaleString()}**`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent("-# 材料沒有被扣掉；先去 `/打工`、`/賣出` 補錢再回來"),
      );
  }
  return new ContainerBuilder()
    .setAccentColor(0xe67e22)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ✅ 你已經有 ${result.recipe.name} 了`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**${result.recipe.name}** 是非消耗品，持有一把就夠了。`),
    );
}
