import type { Client } from "discord.js";
import type { Collection } from "mongodb";
import { randomEncounters, dungeon, mining } from "../../config";
import { weightedRandom } from "./weightedRandom";
import { oreLabel } from "./oreLabel";
import grantCoins = require("../economy/grantCoins");
import { getOrCreate, backpackCapacity, backpackUsed } from "./miningProfile";
import { COIN_EMOJI } from "../../constants/coin";
import type { MiningProfile, MiningProfileDoc, DungeonKey } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";
import { fields, type Fields } from "../../types/mongo";
import type { OreDef } from "./dropTable";
import type { EquipDef } from "./equipDurability";
import logger = require("../../utils/logger");

/**
 * encounters.json 的一筆事件。effect 的欄位依 type 而異，config 只填用得到的那幾個，
 * 所以這裡一律選填——不能靠 JSON 推導（推出來的型別會比程式支援的窄，見計畫書 §5 Phase 3 第一批）。
 */
export interface EncounterEffect {
  type?: string;
  min?: number;
  max?: number;
  mult?: number;
  pct?: number;
  qty?: number;
  ore?: string;
  amount?: number;
  staminaPlus?: number;
  tier?: string;
  hp?: number;
  loseHp?: number;
  loseStamina?: number;
  winChance?: number;
  winMin?: number;
  winMax?: number;
  winCoinsMin?: number;
  winCoinsMax?: number;
  monsterHpMin?: number;
  monsterHpMax?: number;
  hpMin?: number;
  hpMax?: number;
  fragmentChance?: number;
}

export interface EncounterDef {
  id: string;
  name: string;
  emoji?: string;
  weight?: number;
  theme?: DungeonKey | null;
  text?: string;
  effect?: EncounterEffect;
}

export type EncounterContext = "mining" | "dungeon";

function randInt(min?: number, max?: number): number {
  const lo = Math.ceil(min ?? 0);
  const hi = Math.floor(max ?? lo);
  if (hi <= lo) return lo;
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** 地下城武器定義：這支只用到 atk / durability 與顯示欄位 */
interface EncounterWeaponDef extends EquipDef {
  atk?: number;
  name?: string;
  emoji?: string;
}

function weaponDefOf(profile: Pick<MiningProfile, "weapon">): EncounterWeaponDef {
  const weapons = (dungeon.weapons || {}) as Record<string, EncounterWeaponDef>;
  return (profile?.weapon ? weapons[profile.weapon] : undefined) || {};
}

// 戰鬥力 = baseAtk + 武器 ATK（與 dungeonService.playerAtk 同口徑，避免循環依賴而在此重算）。
function weaponAtk(profile: MiningProfile): number {
  const base = dungeon.baseAtk ?? 20;
  return base + (weaponDefOf(profile).atk || 0);
}

function weaponLabel(profile: MiningProfile): string {
  const def = weaponDefOf(profile);
  return `${def.emoji || "👊"} ${def.name || "赤手空拳"}`;
}

// 依情境抽一個突發事件（已套機率門檻）。回傳 def 或 null。
// Phase H+：地下城突發事件依當前主題過濾。
// e.theme === null/undefined 表示任何主題都會觸發；
// e.theme === "mine"/"ruins"/"ice" 表示只在該主題觸發。
// 戰敗後過濾「HP 回復類」事件（避免死人被救活；C2 修正）。
const HP_RESTORE_EFFECTS = new Set(["restore_hp", "restore_full", "gift_hp_potion"]);

export function pickEncounter(
  context: EncounterContext,
  themeId: DungeonKey | null = null,
  battleResult: string | null = null,
  excludeEffects: readonly string[] = [],
): EncounterDef | null {
  const byContext = (randomEncounters as unknown as Record<string, EncounterDef[]>)[context] || [];
  const list = byContext.filter((e) => {
    if (e.theme && e.theme !== themeId) return false;
    if (excludeEffects.includes(e.effect?.type as string)) return false;
    // 戰敗（HP=0）時跳過 HP 回復類事件
    if (battleResult === "lose" && HP_RESTORE_EFFECTS.has(e.effect?.type as string)) return false;
    return true;
  });
  if (!list.length) return null;
  const weights: Record<string, number> = {};
  for (const e of list) weights[e.id] = e.weight || 0;
  const id = weightedRandom(weights);
  return list.find((e) => e.id === id) || null;
}

function coll(client: Client): Collection<MiningProfileDoc> {
  return client.miningProfilesCollection;
}

/** 主行為（挖礦 / 地下城）的結果，供「翻倍本次掉落」「以目前體力為基準增減」等效果參照 */
export interface EncounterBaseResult {
  ore?: string;
  qty?: number;
  stamina?: number;
  staminaMax?: number;
}

export interface EncounterCtx {
  context: EncounterContext;
  userId: string;
  guildId: string;
  member?: MemberLike;
  username?: string;
  baseResult?: EncounterBaseResult | null;
  themeId?: DungeonKey | null;
  battleResult?: string | null;
  encounterRatePct?: number;
  /** 呼叫端用不到的效果（例：鎮上沒有冷卻和體力） */
  excludeEffects?: readonly string[];
}

export interface EncounterPatch {
  /** 挖礦冷卻被清除後的新值（供指令層同步顯示） */
  newCooldownAt?: number;
  /** 地下城體力變動後的值 */
  staminaAfter?: number;
}

export interface EncounterResult {
  id: string;
  name: string;
  emoji: string;
  body: string;
  loot: string[];
  outcome: string | null;
  patch: EncounterPatch;
  diamondGained: number;
}

// 觸發一次突發事件。context: "mining" | "dungeon"。
export async function trigger(client: Client, ctx: EncounterCtx): Promise<EncounterResult | null> {
  const { context, userId, guildId, member, username, baseResult } = ctx;
  if (!randomEncounters?.enabled) return null;
  if (!coll(client)) return null;

  // Phase H+：地下城樓層可在 floors[].encounterRatePct 覆寫全域機率（1F-2F 20%、3F-4F 25%、5F 15%）
  let chance: number;
  if (context === "mining") {
    chance = randomEncounters.miningChance;
  } else if (typeof ctx.encounterRatePct === "number") {
    chance = ctx.encounterRatePct / 100;
  } else {
    chance = randomEncounters.dungeonChance;
  }
  if (!(Math.random() < (chance || 0))) return null;

  const enc = pickEncounter(context, ctx.themeId || null, ctx.battleResult || null, ctx.excludeEffects);
  if (!enc) return null;

  const eff: EncounterEffect = enc.effect || {};
  const lines: string[] = [];
  if (enc.text) lines.push(enc.text);
  // loot：事件實際讓玩家「拿到」的東西（精簡顯示字串），供公開播報用。
  // 只收 gift / bonus 類正向獎勵，戰鬥型事件（精英 / 突襲 / 賭注）不收。
  const loot: string[] = [];
  // outcome：戰鬥型事件（精英 / 突襲 / 賭注）的勝負結果精簡字串，供公開播報用。
  let outcome: string | null = null;
  const patch: EncounterPatch = {};
  let diamondGained = 0;

  try {
    switch (eff.type) {
      case "bonus_coins": {
        const amount = randInt(eff.min, eff.max);
        await grantCoins(client, {
          userId,
          guildId,
          username,
          amount,
          source: "encounter",
          member,
          meta: { encounter: enc.id },
        });
        lines.push(`💰 +${amount.toLocaleString()} ${COIN_EMOJI}`);
        loot.push(`+${amount.toLocaleString()} ${COIN_EMOJI}`);
        break;
      }

      case "bonus_ore_same": {
        const ore = baseResult?.ore;
        const baseQty = baseResult?.qty || 0;
        if (ore && baseQty > 0) {
          const profile = await getOrCreate(client, userId, guildId);
          const space = Math.max(
            0,
            backpackCapacity(profile, mining) - backpackUsed(profile)
          );
          const intended = Math.floor(baseQty * (eff.mult ?? 1));
          const granted = Math.min(intended, space);
          if (granted > 0) {
            await coll(client).updateOne(
              { userId, guildId },
              {
                $inc: {
                  [`backpack.${ore}`]: granted,
                  [`lifetime_ore.${ore}`]: granted,
                },
                $set: fields<MiningProfile>({ updatedAt: new Date() }),
              }
            );
            lines.push(`${oreLabel(ore)} ×${granted}（額外獲得）`);
            loot.push(`${oreLabel(ore)} ×${granted}`);
            if (ore === "diamond") diamondGained += granted;
          }
          // 背包塞不下的部分折算成金幣，不浪費
          const overflow = intended - granted;
          if (overflow > 0) {
            const price = (mining.ores as Record<string, OreDef>)[ore]?.price || 0;
            const coins = overflow * price;
            if (coins > 0) {
              await grantCoins(client, {
                userId,
                guildId,
                username,
                amount: coins,
                source: "encounter",
                member,
                meta: { encounter: enc.id, overflow: true },
              });
              lines.push(
                `🎒 背包已滿，${oreLabel(ore)} ×${overflow} 折算成 +${coins.toLocaleString()} ${COIN_EMOJI}`
              );
              loot.push(`+${coins.toLocaleString()} ${COIN_EMOJI}`);
            }
          }
        }
        break;
      }

      case "bonus_ore": {
        const ore = eff.ore || "iron";
        const profile = await getOrCreate(client, userId, guildId);
        const space = Math.max(
          0,
          backpackCapacity(profile, mining) - backpackUsed(profile)
        );
        const qty = randInt(eff.min, eff.max);
        if (qty <= space) {
          await coll(client).updateOne(
            { userId, guildId },
            {
              $inc: { [`backpack.${ore}`]: qty, [`lifetime_ore.${ore}`]: qty },
              $set: fields<MiningProfile>({ updatedAt: new Date() }),
            }
          );
          lines.push(`${oreLabel(ore)} ×${qty}（額外獲得）`);
          loot.push(`${oreLabel(ore)} ×${qty}`);
          if (ore === "diamond") diamondGained += qty;
        } else {
          // 背包滿了折算成等值金幣，避免戰利品憑空消失
          const price = (mining.ores as Record<string, OreDef>)[ore]?.price || 0;
          const coins = price * qty;
          if (coins > 0) {
            await grantCoins(client, {
              userId,
              guildId,
              username,
              amount: coins,
              source: "encounter",
              member,
              meta: { encounter: enc.id, overflow: true },
            });
          }
          lines.push(
            `🎒 背包已滿，${oreLabel(ore)} ×${qty} 折算成 +${coins.toLocaleString()} ${COIN_EMOJI}`
          );
          if (coins > 0) loot.push(`+${coins.toLocaleString()} ${COIN_EMOJI}`);
        }
        break;
      }

      case "lose_ore": {
        const ore = baseResult?.ore;
        const baseQty = baseResult?.qty || 0;
        if (ore && baseQty > 0) {
          const profile = await getOrCreate(client, userId, guildId);
          const have = (profile.backpack || {})[ore] || 0;
          let lost = Math.floor(baseQty * (eff.pct ?? 0.5));
          if (lost < 1) lost = 1;
          if (lost > have) lost = have;
          if (lost > 0) {
            await coll(client).updateOne(
              { userId, guildId },
              {
                $inc: { [`backpack.${ore}`]: -lost },
                $set: fields<MiningProfile>({ updatedAt: new Date() }),
              }
            );
            lines.push(`💥 損失 ${oreLabel(ore)} ×${lost}`);
          }
        }
        break;
      }

      case "clear_cd": {
        const now = Date.now();
        await coll(client).updateOne(
          { userId, guildId },
          { $set: fields<MiningProfile>({ mine_cooldown_at: now, updatedAt: new Date() }) }
        );
        patch.newCooldownAt = now;
        break;
      }

      case "gift_potion": {
        const qty = eff.qty || 1;
        await coll(client).updateOne(
          { userId, guildId },
          {
            $inc: { luck_potion_uses: qty },
            $set: fields<MiningProfile>({ updatedAt: new Date() }),
          }
        );
        lines.push(`🍀 幸運藥水 ×${qty}`);
        loot.push(`🍀 幸運藥水 ×${qty}`);
        break;
      }

      case "gift_treasure_map_fragment": {
        const qty = eff.qty || 1;
        await coll(client).updateOne(
          { userId, guildId },
          {
            $inc: { treasure_map_fragments: qty },
            $set: fields<MiningProfile>({ updatedAt: new Date() }),
          }
        );
        lines.push(`📜 藏寶圖碎片 ×${qty}（集 6 張可在工坊合成藏寶圖）`);
        loot.push(`📜 藏寶圖碎片 ×${qty}`);
        break;
      }

      case "gift_cd_ticket": {
        const qty = eff.qty || 1;
        await coll(client).updateOne(
          { userId, guildId },
          {
            $inc: { cd_ticket_count: qty },
            $set: fields<MiningProfile>({ updatedAt: new Date() }),
          }
        );
        lines.push(`🎫 CD 縮短券 ×${qty}`);
        loot.push(`🎫 CD 縮短券 ×${qty}`);
        break;
      }

      case "restore_stamina":
      case "lose_stamina": {
        const max = baseResult?.staminaMax ?? (dungeon.staminaMax ?? 12);
        const cur =
          typeof baseResult?.stamina === "number" ? baseResult.stamina : max;
        const delta =
          eff.type === "restore_stamina"
            ? eff.amount || 1
            : -(eff.amount || 1);
        const next = clamp(cur + delta, 0, max);
        const set: Fields<MiningProfile> = { stamina: next, updatedAt: new Date() };
        if (next >= max) set.stamina_updated_at = 0;
        else if (cur >= max) set.stamina_updated_at = Date.now();

        // Phase H+ lose_stamina 可選附加 hp 扣血（陷阱 / 毒霧用）
        if (eff.type === "lose_stamina" && (eff.hp ?? 0) > 0) {
          const profile = await getOrCreate(client, userId, guildId);
          const hpCur = typeof profile.hp_current === "number" ? profile.hp_current : 100;
          const hpAfter = Math.max(0, hpCur - (eff.hp as number));
          set.hp_current = hpAfter;
          set.hp_updated_at = Date.now();
          lines.push(`❤️ HP -${hpCur - hpAfter}（${hpAfter}）`);
        }

        await coll(client).updateOne({ userId, guildId }, { $set: fields<MiningProfile>(set) });
        patch.staminaAfter = next;
        const diff = next - cur;
        if (diff !== 0) {
          lines.push(`🔋 體力 ${diff > 0 ? "+" : ""}${diff}（${next}/${max}）`);
        }
        break;
      }

      case "restore_hp": {
        const profile = await getOrCreate(client, userId, guildId);
        const hpService = require("../dungeon/hpService") as typeof import("../dungeon/hpService");
        const { getFoodHpMaxBonus } = require("../fishing/cookService") as typeof import("../fishing/cookService");
        const level = await levelOf(client, userId, guildId);
        const hpMaxV = hpService.hpMax(level, { food: getFoodHpMaxBonus(profile) });
        const cur = typeof profile.hp_current === "number" ? profile.hp_current : hpMaxV;
        const amount = Math.max(0, eff.amount || 0);
        const next = Math.min(hpMaxV, cur + amount);
        await coll(client).updateOne(
          { userId, guildId },
          {
            $set: fields<MiningProfile>({
              hp_current: next,
              hp_updated_at: next >= hpMaxV ? 0 : Date.now(),
              updatedAt: new Date(),
            }),
          },
        );
        lines.push(`❤️ HP +${next - cur}（${next}/${hpMaxV}）`);
        break;
      }

      case "restore_full": {
        // 隱士庇護：滿 HP + 體力 +N
        const profile = await getOrCreate(client, userId, guildId);
        const hpService = require("../dungeon/hpService") as typeof import("../dungeon/hpService");
        const { getFoodHpMaxBonus } = require("../fishing/cookService") as typeof import("../fishing/cookService");
        const level = await levelOf(client, userId, guildId);
        const hpMaxV = hpService.hpMax(level, { food: getFoodHpMaxBonus(profile) });
        const max = baseResult?.staminaMax ?? (dungeon.staminaMax ?? 12);
        const cur = typeof baseResult?.stamina === "number" ? baseResult.stamina : max;
        const staPlus = eff.staminaPlus || 1;
        const nextSta = Math.min(max, cur + staPlus);
        const set: Fields<MiningProfile> = {
          hp_current: hpMaxV,
          hp_updated_at: 0,
          stamina: nextSta,
          updatedAt: new Date(),
        };
        if (nextSta >= max) set.stamina_updated_at = 0;
        else if (cur >= max) set.stamina_updated_at = Date.now();
        await coll(client).updateOne({ userId, guildId }, { $set: fields<MiningProfile>(set) });
        patch.staminaAfter = nextSta;
        lines.push(`❤️ HP 補滿（${hpMaxV}/${hpMaxV}）`);
        if (nextSta > cur) lines.push(`🔋 體力 +${nextSta - cur}（${nextSta}/${max}）`);
        break;
      }

      case "gift_hp_potion": {
        // 戰士遺骸：贈送 1 瓶生命藥水（依 tier）
        const tier = (eff.tier === "medium" || eff.tier === "large") ? eff.tier : "small";
        const field = `hp_potion_${tier}` as "hp_potion_small" | "hp_potion_medium" | "hp_potion_large";
        const qty = Math.max(1, eff.qty || 1);
        const potions = (dungeon.hpPotions || {}) as Record<string, { name?: string; stackMax?: number }>;
        const stackMax = potions[tier]?.stackMax || 99;
        const profile = await getOrCreate(client, userId, guildId);
        const owned = profile[field] || 0;
        const give = Math.min(qty, Math.max(0, stackMax - owned));
        if (give > 0) {
          await coll(client).updateOne(
            { userId, guildId },
            {
              $inc: { [field]: give },
              $set: fields<MiningProfile>({ updatedAt: new Date() }),
            },
          );
          const tierName = potions[tier]?.name || `生命藥水（${tier}）`;
          lines.push(`💊 ${tierName} ×${give}`);
          loot.push(`💊 ${tierName} ×${give}`);
        } else {
          lines.push("你的生命藥水已達持有上限，這次沒拿到。");
        }
        break;
      }

      case "gamble_coins": {
        // 詛咒祭壇 / 礦車失控等：依 winChance 賭一把，勝得金幣，敗扣體力（+ 可選 HP）
        const won = Math.random() < (eff.winChance ?? 0.6);
        if (won) {
          const coins = randInt(eff.winMin ?? 300, eff.winMax ?? 700);
          await grantCoins(client, {
            userId,
            guildId,
            username,
            amount: coins,
            source: "encounter",
            member,
            meta: { encounter: enc.id, result: "win" },
          });
          lines.push(`⚖️ 你鼓起勇氣抓住機會，奪得 +${coins.toLocaleString()} ${COIN_EMOJI}！`);
          outcome = `搏一把成功，奪得 +${coins.toLocaleString()} ${COIN_EMOJI}`;
        } else {
          const max = baseResult?.staminaMax ?? (dungeon.staminaMax ?? 12);
          const cur = typeof baseResult?.stamina === "number" ? baseResult.stamina : max;
          const lose = eff.loseStamina || 0;
          const next = clamp(cur - lose, 0, max);
          const set: Fields<MiningProfile> = { stamina: next, updatedAt: new Date() };
          if (cur >= max && lose > 0) set.stamina_updated_at = Date.now();

          // Phase H+：可選 loseHp（礦車失控撞傷）
          let hpLost = 0;
          if ((eff.loseHp ?? 0) > 0) {
            const profile = await getOrCreate(client, userId, guildId);
            const hpCur = typeof profile.hp_current === "number" ? profile.hp_current : 100;
            const hpAfter = Math.max(0, hpCur - (eff.loseHp as number));
            hpLost = hpCur - hpAfter;
            set.hp_current = hpAfter;
            set.hp_updated_at = Date.now();
            lines.push(`💥 你被撞傷，HP -${hpLost}（${hpAfter}）`);
          }

          await coll(client).updateOne({ userId, guildId }, { $set: fields<MiningProfile>(set) });
          patch.staminaAfter = next;
          if (lose > 0) {
            lines.push(`⚖️ 機關觸發！損失 ${lose} 點體力。`);
          } else if (!eff.loseHp) {
            lines.push("⚖️ 機關觸發！但沒造成實際損失，下次注意點。");
          }
          const losses: string[] = [];
          if (hpLost > 0) losses.push(`HP -${hpLost}`);
          if (lose > 0) losses.push(`體力 -${lose}`);
          outcome = losses.length ? `機關觸發，${losses.join("、")}` : "機關觸發，但安然無事";
        }
        break;
      }

      case "gift_whetstone_inferior": {
        // 遺忘的鍛爐：贈送一塊劣質磨石（遵守持有上限 20）
        const WHETSTONE_INFERIOR_MAX = 20;
        const profile = await getOrCreate(client, userId, guildId);
        const owned = profile.whetstone_inferior_count || 0;
        const give = Math.min(eff.qty || 1, Math.max(0, WHETSTONE_INFERIOR_MAX - owned));
        if (give > 0) {
          await coll(client).updateOne(
            { userId, guildId },
            {
              $inc: { whetstone_inferior_count: give },
              $set: fields<MiningProfile>({ updatedAt: new Date() }),
            }
          );
          lines.push(`🪨 劣質磨石 ×${give}（可在 /背包 使用）`);
          loot.push(`🪨 劣質磨石 ×${give}`);
        } else {
          lines.push("你的劣質磨石已達持有上限，這次沒拿到。");
        }
        break;
      }

      case "repair_weapon": {
        const profile = await getOrCreate(client, userId, guildId);
        const wdef = weaponDefOf(profile);
        if (profile.weapon !== "fist" && wdef.durability) {
          const buildingService = require("../guildClub/buildingService") as typeof import("../guildClub/buildingService");
          const pct = await buildingService.getEquipmentMaxDurabilityPct(client, userId, guildId);
          // 儲存的是「原始上限」；補耐久補到「有效上限」（原始 × 鐵匠鋪加成 + 維修工具 bonus）。
          const { effectiveMaxOf } = require("./equipDurability") as typeof import("./equipDurability");
          const baseMax =
            typeof profile.weapon_max_durability === "number"
              ? profile.weapon_max_durability
              : wdef.durability;
          const effMax =
            (typeof profile.weapon_max_durability === "number"
              ? effectiveMaxOf(profile, "weapon", pct)
              : buildingService.effectiveMaxDurability(wdef.durability, pct)) as number;
          const cur =
            typeof profile.weapon_durability === "number"
              ? profile.weapon_durability
              : effMax;
          const next = eff.pct
            ? clamp(cur + Math.ceil(effMax * eff.pct), 0, effMax)
            : effMax;
          await coll(client).updateOne(
            { userId, guildId },
            {
              $set: fields<MiningProfile>({
                weapon_durability: next,
                weapon_max_durability: baseMax,
                updatedAt: new Date(),
              }),
            }
          );
          if (eff.pct) {
            lines.push(
              `🛠️ ${wdef.emoji || "⚔️"} ${wdef.name} 耐久 ${cur} → ${next}/${effMax}`
            );
          } else {
            lines.push(
              `🛠️ ${wdef.emoji || "⚔️"} ${wdef.name} 耐久恢復至 ${effMax}`
            );
          }
        } else {
          lines.push("可惜你沒有需要保養的武器。");
        }
        break;
      }

      case "ambush": {
        const profile = await getOrCreate(client, userId, guildId);
        const atk = weaponAtk(profile);
        const hp = randInt(eff.monsterHpMin, eff.monsterHpMax);
        const winRate = clamp(
          atk / hp,
          dungeon.winRateMin ?? 0.2,
          dungeon.winRateMax ?? 0.9
        );
        const won = Math.random() < winRate;
        if (won) {
          const coins = randInt(eff.winCoinsMin, eff.winCoinsMax);
          await grantCoins(client, {
            userId,
            guildId,
            username,
            amount: coins,
            source: "encounter",
            member,
            meta: { encounter: enc.id, combat: "win" },
          });
          lines.push(
            `🦇 怪物突襲！你用 ${weaponLabel(profile)} 擊退了牠，奪得 +${coins.toLocaleString()} ${COIN_EMOJI}`
          );
          outcome = `擊退來犯，奪得 +${coins.toLocaleString()} ${COIN_EMOJI}`;
        } else {
          // 落敗：被打斷採集，掉落本次部分礦石（赤手空拳更容易吃癟）
          const ore = baseResult?.ore;
          const baseQty = baseResult?.qty || 0;
          let lost = 0;
          if (ore && baseQty > 0) {
            const have = (profile.backpack || {})[ore] || 0;
            lost = Math.min(have, Math.max(1, Math.ceil(baseQty / 2)));
            if (lost > 0) {
              await coll(client).updateOne(
                { userId, guildId },
                {
                  $inc: { [`backpack.${ore}`]: -lost },
                  $set: fields<MiningProfile>({ updatedAt: new Date() }),
                }
              );
            }
          }
          const tail =
            profile.weapon === "fist"
              ? "（赤手空拳實在難以招架，去 `/合成` 打把劍吧！）"
              : "";
          lines.push(
            `🦇 怪物突襲！你不敵逃竄` +
              (lost > 0 ? `，掉落 ${oreLabel(ore)} ×${lost}` : "") +
              `。${tail}`
          );
          outcome = lost > 0 ? `不敵逃竄，掉落 ${oreLabel(ore)} ×${lost}` : "不敵逃竄，所幸沒損失";
        }
        break;
      }

      case "elite": {
        const profile = await getOrCreate(client, userId, guildId);
        const atk = weaponAtk(profile);
        const hp = randInt(eff.hpMin, eff.hpMax);
        const winRate = clamp(
          atk / hp,
          dungeon.winRateMin ?? 0.2,
          dungeon.winRateMax ?? 0.9
        );
        const won = Math.random() < winRate;
        if (won) {
          const coins = randInt(eff.winCoinsMin, eff.winCoinsMax);
          const inc: Partial<Record<"legendary_fragments", number>> = {};
          let frag = 0;
          if (Math.random() < (eff.fragmentChance || 0)) {
            frag = 1;
            inc.legendary_fragments = 1;
          }
          if (Object.keys(inc).length) {
            await coll(client).updateOne(
              { userId, guildId },
              { $inc: inc, $set: fields<MiningProfile>({ updatedAt: new Date() }) }
            );
          }
          await grantCoins(client, {
            userId,
            guildId,
            username,
            amount: coins,
            source: "encounter",
            member,
            meta: { encounter: enc.id, combat: "win" },
          });
          lines.push(
            `👹 精英怪現身！你擊敗了牠（HP ${hp}），奪得 +${coins.toLocaleString()} ${COIN_EMOJI}` +
              (frag ? `　✨ 傳說素材碎片 ×1` : "")
          );
          outcome = `擊敗精英，奪得 +${coins.toLocaleString()} ${COIN_EMOJI}` +
            (frag ? `、✨ 傳說素材碎片 ×1` : "");
        } else {
          const max = baseResult?.staminaMax ?? (dungeon.staminaMax ?? 10);
          const cur =
            typeof baseResult?.stamina === "number"
              ? baseResult.stamina
              : max;
          const next = clamp(cur - (eff.loseStamina || 1), 0, max);
          const set: Fields<MiningProfile> = { stamina: next, updatedAt: new Date() };
          if (cur >= max) set.stamina_updated_at = Date.now();
          await coll(client).updateOne({ userId, guildId }, { $set: fields<MiningProfile>(set) });
          patch.staminaAfter = next;
          lines.push(
            `👹 精英怪現身（HP ${hp}）！你不敵敗退，損失 ${cur - next} 體力。`
          );
          outcome = `不敵精英，體力 -${cur - next}`;
        }
        break;
      }

      default:
        break;
    }
  } catch (e) {
    logger.warn(`突發事件 ${enc.id} 處理失敗：${(e as Error).message}`);
    return null;
  }

  return {
    id: enc.id,
    name: enc.name,
    emoji: enc.emoji || "❗",
    body: lines.join("\n"),
    loot,
    outcome,
    patch,
    diamondGained,
  };
}

// restore_hp / restore_full 共用：UserLevels 可能只有 totalXp 而沒有 level 欄位。
async function levelOf(client: Client, userId: string, guildId: string): Promise<number> {
  if (!client?.userLevelsCollection) return 0;
  const doc = await client.userLevelsCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  if (!doc) return 0;
  if (typeof doc.level === "number") return doc.level;
  try {
    const { getLevelProgress } = require("../../utils/levelMath") as typeof import("../../utils/levelMath");
    return getLevelProgress(doc.totalXp || 0).level || 0;
  } catch { return 0; }
}
