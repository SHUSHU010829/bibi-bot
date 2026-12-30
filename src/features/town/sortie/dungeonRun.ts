// 地城出勤：每段是同一層的幾場連戰，血量帶到下一場。
// 戰鬥數值、通關進度、耐久與 mini-BOSS 規則沿用 dungeonService / floorService。
import type { Client } from "discord.js";
import { ObjectId } from "mongodb";
import { dungeon } from "../../../config";
import type { MiningProfile, SortieHaul } from "../../../types/db";
import { getOrCreate } from "../../mining/miningProfile";
import { oreLabel } from "../../mining/oreLabel";
import { materialLabel } from "../../mining/craftMaterials";
import * as dungeonService from "../../mining/dungeonService";
import * as battleEngine from "../../dungeon/battleEngine";
import * as floorService from "../../dungeon/floorService";
import * as swordBreakService from "../../dungeon/swordBreakService";
import * as bus from "../../eventBus";
import grantActivityXp = require("../../leveling/grantActivityXp");
import logger = require("../../../utils/logger");
import { addCoins, addItem, cfg, segmentBoost, stochasticRound } from "./rules";
import { seedLabel } from "./labels";
import type { GatherActor, GatherInput } from "./gather";

export interface Floor {
  theme: string;
  floor: number;
}

export const parseFloor = (option: string): Floor => {
  const [theme, floor] = option.split(":");
  return { theme, floor: Number(floor) };
};

interface FloorStats {
  name?: string;
  emoji?: string;
  weaponDurabilityCost?: number;
  rewardMultiplier?: number;
  clearReward?: number;
  encounterRatePct?: number;
}

interface MiniBoss {
  id: string;
  name: string;
  emoji?: string;
  hp: number;
  atk: number;
  weaponDurabilityCost?: number;
  clearReward?: number;
  phase2HpRatio?: number;
  phase2AtkMult?: number;
  armorTurns?: number;
  paralyzeChance?: number;
}

export async function battleContext(client: Client, actor: GatherActor) {
  const { userId, guildId } = actor;
  const [club, level, profile] = await Promise.all([
    dungeonService.getMemberClub(client, userId, guildId),
    dungeonService.getPlayerLevel(client, userId, guildId),
    getOrCreate(client, userId, guildId),
  ]);
  const stats = await dungeonService.battlePlayerFor(client, { userId, guildId, profile, club, level });
  return { club, level, profile, ...stats };
}

export function floorDef({ floor }: Floor): FloorStats | null {
  return (dungeon.floors as unknown as (FloorStats & { floor: number })[]).find((f) => f.floor === floor) || null;
}

function monsterFor(spot: Floor, boost: number, boss: MiniBoss | null) {
  const base = boss
    ? { id: boss.id, name: boss.name, emoji: boss.emoji || "👹", hp: boss.hp, atk: boss.atk, skills: [], def: 0 }
    : dungeonService.pickMonsterForFloor(spot.theme, spot.floor);
  if (!base) return null;
  return { ...base, hp: Math.round(base.hp * (1 + boost)), atk: Math.round((base.atk || 0) * (1 + boost)) };
}

const bossMechanics = (boss: MiniBoss | null) =>
  boss
    ? {
        phase2HpRatio: boss.phase2HpRatio,
        phase2AtkMult: boss.phase2AtkMult,
        armorTurns: boss.armorTurns,
        paralyzeChance: boss.paralyzeChance,
      }
    : null;

/** 用現行戰鬥引擎試算整段打贏的機率，不寫任何資料。boost 是怪物血量與攻擊的加成。 */
export async function winOdds(
  client: Client,
  actor: GatherActor,
  spot: Floor,
  boost: number,
  boss: MiniBoss | null = null,
): Promise<number> {
  const { player } = await battleContext(client, actor);
  const battles = boss ? 1 : cfg().dungeon.battlesPerSegment;
  const samples = cfg().dungeon.oddsSamples;
  let cleared = 0;
  for (let s = 0; s < samples; s += 1) {
    let current = { ...player, potions: { ...player.potions } };
    let wins = 0;
    for (let b = 0; b < battles && current.hp_current > 0; b += 1) {
      const monster = monsterFor(spot, boost, boss);
      if (!monster) break;
      const result = battleEngine.simulate({ player: current, monster, miniBoss: bossMechanics(boss) });
      if (result.result !== "win") break;
      wins += 1;
      current = {
        ...current,
        hp_current: result.playerEnd.hp_current,
        shield_durability: result.playerEnd.shield_durability,
        potions: { ...result.playerEnd.potions },
      };
    }
    if (wins === battles) cleared += 1;
  }
  return cleared / samples;
}

export async function availableBoss(client: Client, actor: GatherActor, spot: Floor): Promise<MiniBoss | null> {
  const profile = await getOrCreate(client, actor.userId, actor.guildId);
  const level = await dungeonService.getPlayerLevel(client, actor.userId, actor.guildId);
  const state = floorService.miniBossUnlockState(profile, level, spot.theme);
  return state.unlocked ? (state.miniBoss as MiniBoss) : null;
}

export function rollSpoils(
  profile: MiningProfile,
  theme: string,
  haul: SortieHaul,
  rolls: number,
  mult: number,
  input: Pick<GatherInput, "rare" | "hot" | "rareMult">,
): string[] {
  const rareBoost = input.rare ? cfg().rareBoost * (input.hot ? cfg().hotZoneMult : 1) * (input.rareMult ?? 1) : 0;
  const gained = new Map<string, { label: string; qty: number }>();
  const add = (field: string, label: string, qty: number) => {
    addItem(haul, field, qty);
    gained.set(field, { label, qty: (gained.get(field)?.qty || 0) + qty });
  };
  let coins = 0;
  const lootMult = themeDef(theme)?.lootMult ?? {};

  for (let i = 0; i < rolls; i += 1) {
    const loot = dungeonService.rollLoot(profile, 0, (l, weight) => {
      // 縮短券在鎮上沒有用途；稀有素材只在第三段掉
      if (l.kind === "cd_ticket") return 0;
      if (l.kind === "fragment" || l.id === "seed_black_rose") return weight * rareBoost;
      return weight * (lootMult[l.id] ?? 1);
    });
    const kind = loot.kind || loot.id;
    if (kind === "ore") {
      const ore = loot.ore || "iron";
      add(`backpack.${ore}`, oreLabel(ore), Math.max(1, Math.floor((loot.qty || 1) * mult)));
    } else if (kind === "coins") {
      const lo = loot.minCoins ?? 150;
      const hi = loot.maxCoins ?? 300;
      coins += Math.floor((Math.floor(Math.random() * (hi - lo + 1)) + lo) * mult);
    } else if (kind === "fragment") {
      add("legendary_fragments", materialLabel("legendary_fragment"), loot.qty || 1);
    } else if (kind === "luck_potion") {
      add("luck_potion_uses", "🧪 幸運藥水", loot.qty || 1);
    } else if (kind === "slime") {
      add("backpack.monster_slime", "💧 怪物黏液", Math.max(1, Math.floor((loot.qty || 1) * mult)));
    } else if (kind === "seed" && loot.seedKey) {
      add(`seed_bag.${loot.seedKey}`, seedLabel(loot.seedKey), loot.qty || 1);
    }
  }
  addCoins(haul, "dungeon", coins);
  const shown = [...gained.values()].map((g) => `${g.label} ×${g.qty}`);
  if (coins > 0) shown.push(`💰 ${coins.toLocaleString()} 幣`);
  return shown;
}

/** 打一段。回傳 won=false 代表這趟失敗。 */
export async function fightSegment(
  client: Client,
  spot: Floor,
  segment: number,
  input: GatherInput,
  boss: MiniBoss | null,
): Promise<{ lines: string[]; won: boolean }> {
  const { actor, haul, portions, yieldMult } = input;
  const { userId, guildId } = actor;
  const f: FloorStats = boss ? bossStats(boss) : floorDef(spot) || {};
  const boost = segmentBoost(spot.floor, segment) - (boss ? (input.bossEase ?? 0) : 0);
  const { lines, wins, battles } = await runBattles(client, actor, haul, spot, boost, boss);

  if (wins > 0) {
    const rolls = stochasticRound(
      (portions * cfg().dungeon.lootRollsPerPortion * wins * yieldMult) / battles,
    );
    const profile = await getOrCreate(client, userId, guildId);
    const shown = rollSpoils(profile, spot.theme, haul, rolls, f.rewardMultiplier || 1, input);
    // mini-BOSS 勝利至少給一個傳說碎片
    if (boss && !haul.items.legendary_fragments) {
      addItem(haul, "legendary_fragments", 1);
      shown.push(`${materialLabel("legendary_fragment")} ×1`);
    }
    if (shown.length) lines.push(shown.join("　"));
  }
  return { lines, won: wins === battles };
}

const bossStats = (boss: MiniBoss): FloorStats => ({
  weaponDurabilityCost: boss.weaponDurabilityCost || 4,
  rewardMultiplier: 4,
  clearReward: boss.clearReward || 0,
});

/** 連戰：血量帶到下一場，耐久、藥水與通關紀錄照實扣寫。recordFloor=false 不推進樓層解鎖（遠征用）。 */
export async function runBattles(
  client: Client,
  actor: GatherActor,
  haul: SortieHaul,
  spot: Floor,
  boost: number,
  boss: MiniBoss | null,
  { recordFloor = true }: { recordFloor?: boolean } = {},
): Promise<{ lines: string[]; wins: number; battles: number }> {
  const { userId, guildId } = actor;
  const f: FloorStats = boss ? bossStats(boss) : floorDef(spot) || {};
  const battles = boss ? 1 : cfg().dungeon.battlesPerSegment;
  const lines: string[] = [];
  let wins = 0;

  for (let b = 0; b < battles; b += 1) {
    const ctx = await battleContext(client, actor);
    const { profile, club, player, hpMaxV } = ctx;
    if (ctx.hpSt.hp < 1) break;
    const monster = monsterFor(spot, boost, boss);
    if (!monster) break;
    const battle = battleEngine.simulate({ player, monster, miniBoss: bossMechanics(boss) });
    const won = battle.result === "win";
    const before = profile.weapon;

    const inc: Record<string, number> = {};
    const set: Record<string, unknown> & { hp_current: number; hp_updated_at: number } = {
      hp_current: Math.max(0, battle.playerEnd.hp_current),
      hp_updated_at: battle.playerEnd.hp_current >= hpMaxV ? 0 : Date.now(),
      hp_potion_small: battle.playerEnd.potions.small,
      hp_potion_medium: battle.playerEnd.potions.medium,
      hp_potion_large: battle.playerEnd.potions.large,
      updatedAt: new Date(),
    };
    if (profile.shield && typeof profile.shield_durability === "number") {
      set.shield_durability = Math.max(0, battle.playerEnd.shield_durability);
    }

    let weaponBroke = false;
    if (profile.weapon !== "fist" && typeof profile.weapon_durability === "number") {
      const savePct = dungeonService.clubBuildingPct(club, "combat_durability_save_pct");
      if (!dungeonService.rollDurabilitySave(savePct)) {
        const cost = (f.weaponDurabilityCost || 1) + swordBreakService.undeadExtraDurabilityCost(profile);
        if (profile.weapon_durability - cost <= 0) {
          weaponBroke = true;
          set.weapon = "fist";
          set.weapon_durability = null;
        } else {
          inc.weapon_durability = -cost;
        }
      }
    }

    let floorEvents: { theme: string; floor: number }[] = [];
    if (won) {
      wins += 1;
      inc.dungeon_count = 1;
      // 通關獎金每趟只發一次
      if (boss || !haul.battles.some((x) => x.won && !x.isMiniBoss)) {
        addCoins(haul, "dungeon", f.clearReward || 0);
      }
      if (boss) {
        inc[`mini_boss_kills.${spot.theme}`] = 1;
        inc.dragon_slayer_kills = 1;
      } else if (recordFloor) {
        const update = floorService.buildClearedUpdate(profile, spot.theme, spot.floor);
        Object.assign(inc, update.inc);
        Object.assign(set, update.set);
        floorEvents = update.events;
      }
      const curse = swordBreakService.rollUndeadCurse(profile);
      if (curse) {
        if (curse.coinLoss > 0 && haul.coins.dungeon) {
          haul.coins.dungeon = Math.max(0, haul.coins.dungeon - curse.coinLoss);
        }
        if (curse.hpLossPct > 0) {
          const drain = Math.floor((hpMaxV * curse.hpLossPct) / 100);
          set.hp_current = Math.max(1, set.hp_current - drain);
          set.hp_updated_at = Date.now();
        }
        lines.push("👻 亡靈軍團作祟，奪走了一部分收穫與血量");
      }
    }
    // mini-BOSS 是單次遭遇，打過（不論勝敗）就要重新累積
    if (boss) {
      Object.assign(set, floorService.buildMiniBossConsumeUpdate(profile, spot.theme).set);
      inc[`mini_boss_encounter_seq.${spot.theme}`] = 1;
    }

    await client.miningProfilesCollection.updateOne(
      { userId, guildId },
      { ...(Object.keys(inc).length ? { $inc: inc } : {}), $set: set },
    );
    haul.battles.push({ won, floor: spot.floor, theme: spot.theme, isMiniBoss: !!boss });
    haul.xp += grantActivityXp.roll("dungeon");

    lines.push(
      `${won ? "✅" : battle.result === "draw" ? "⏳" : "💀"} ${monster.emoji || "👾"} ${monster.name}　❤️ ${Math.max(0, battle.playerEnd.hp_current)}/${hpMaxV}`,
    );
    if (battle.result === "draw") lines.push("-# 打到回合上限還分不出勝負，只能撤退，這算失敗。");
    recordRun(client, { userId, guildId, spot, monster, battle, boss: !!boss });
    bus.emit("dungeon.cleared", {
      userId,
      guildId,
      won,
      theme: spot.theme,
      floor: spot.floor,
      monster: monster.name,
      dungeonCount: (profile.dungeon_count || 0) + (won ? 1 : 0),
    });
    for (const ev of floorEvents) {
      bus.emit("dungeon.floor_unlocked", { userId, guildId, theme: ev.theme, floor: ev.floor });
      lines.push(`🔓 解鎖了 ${ev.floor}F`);
    }
    if (won && boss) {
      const kills = (profile.mini_boss_kills as Record<string, number> | undefined)?.[spot.theme] || 0;
      bus.emit("dungeon.mini_boss_defeated", { userId, guildId, theme: spot.theme, killCount: kills + 1 });
    }
    if (weaponBroke) {
      lines.push("💥 武器斷了，之後赤手空拳");
      if (swordBreakService.isTrackedSword(before)) {
        swordBreakService
          .handleLegendaryBreak(client, { userId, guildId, weapon: before } as NonNullable<
            Parameters<typeof swordBreakService.handleLegendaryBreak>[1]
          >)
          .catch((e) => logger.error(`town sword break: ${e}`));
      }
    }
    if (!won) break;
  }

  return { lines, wins, battles };
}

function recordRun(
  client: Client,
  {
    userId,
    guildId,
    spot,
    monster,
    battle,
    boss,
  }: {
    userId: string;
    guildId: string;
    spot: Floor;
    monster: { id?: string; name: string; emoji?: string };
    battle: ReturnType<typeof battleEngine.simulate>;
    boss: boolean;
  },
): void {
  if (!client.dungeonRunsCollection) return;
  const endedAt = new Date();
  client.dungeonRunsCollection
    .insertOne({
      run_id: new ObjectId().toString(),
      user_id: userId,
      guild_id: guildId,
      theme: spot.theme,
      floor: spot.floor,
      monster_id: monster.id,
      monster_name: monster.name,
      monster_emoji: monster.emoji,
      result: battle.result,
      battle_log: battle.log.slice(0, 100),
      damage_dealt: battle.damageDealt,
      damage_taken: battle.damageTaken,
      stamina_cost: 0,
      pet_id: null,
      is_milestone: boss,
      rewards: {},
      started_at: new Date(endedAt.getTime() - battle.turns * 1000),
      ended_at: endedAt,
    } as Parameters<typeof client.dungeonRunsCollection.insertOne>[0])
    .catch((e) => logger.warn(`DungeonRuns insert: ${e.message}`));
}

interface ThemeDef {
  id: string;
  name: string;
  /** 主題偏重的掉落：掉落 id → 權重倍率，各主題的總價值要相近 */
  lootMult?: Record<string, number>;
  lootHint?: string;
}

const themeDef = (themeId: string) => (dungeon.themes as unknown as ThemeDef[]).find((t) => t.id === themeId);

export const themeName = (themeId: string): string => themeDef(themeId)?.name || "地城";
export const themeHint = (themeId: string): string => themeDef(themeId)?.lootHint || "";
