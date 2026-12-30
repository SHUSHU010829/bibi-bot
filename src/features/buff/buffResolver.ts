// 統一 buff 解析門面。
//
// 目的：把散落各處的加成來源（鎬子 / 幸運藥水 / Twitch 訂閱 / 伺服器加成 /
// 抖內 / 商店 buff…）收斂成單一查詢入口，供決鬥、地城、挖礦與 /buff 總覽使用。
// 未來新增 buff 來源（公會 Phase A、技能 Phase S3、食物 S4、活動 S5）時，
// 只需在此檔對應分支擴充，呼叫端不需改動，也不應再直接讀 UserCoins.activeBuffs。
//
// 注意：金幣倍率的「實際套用」仍由 grantCoins 負責（load-bearing 的集中點）；
// 這裡的 getEffectiveIncomeMultiplier 提供統一「查詢」口徑，供 summary / 未來來源彙整。

import type { Client } from "discord.js";

import * as miningResolve from "../mining/buffResolver";
import type { MiningBuffResolve } from "../mining/buffResolver";
import { playerAtk } from "../mining/dungeonService";
import { getOrCreate } from "../mining/miningProfile";
import { getCoinTwitchSubBonus, getCoinServerBoostBonus } from "../economy/coinMultiplier";
import { getActiveBuffMultiplier } from "../shop/activeBuff";
import * as eventEngine from "../event/eventEngine";
import * as twitchPerks from "../mining/twitchPerks";
import {
  getFoodFarmYieldBonus,
  getFoodFishingCdBonus,
  getFoodMiningCdBonus,
} from "../fishing/cookService";
import { MONEY_EMOJI } from "../../constants/coin";
import {
  donation,
  levelSystem,
  guildClub,
  fishing,
  boosterPerks,
  worldEvents,
} from "../../config";
import * as buildingService from "../guildClub/buildingService";
import type { BuildingBuffs } from "../guildClub/buildingService";
import * as worldEventBuffs from "../worldEvent/worldEventBuffs";
import * as roleCdPerks from "./roleCdPerks";
import { hasRole, hasRoleCache, type MemberLike } from "../../utils/memberRoles";
import type { GuildClubBanquet, GuildClubBuildings, MiningProfile } from "../../types/db";

/** config.eventSystem.events[].effects 裡與挖礦有關的兩個鍵（見 features/event/eventEngine.js） */
interface EventMiningEffects {
  miningLuckBonus?: number;
  miningQtyBonus?: number;
}

/** config.guildClub.levels[].buffs 與公會宴會共用的條目形狀 */
export interface ClubBuff {
  type: string;
  value: number;
}

/** guildsClubCollection 文件裡這一層用到的部分（完整型別待 guild_club 模組轉換時補齊） */
export interface ClubForBuffs {
  guild_club_id: string;
  name: string;
  level: number;
  buildings?: GuildClubBuildings;
  active_banquet?: GuildClubBanquet | null;
}

export interface GuildClubBuffs {
  club: ClubForBuffs | null;
  level: number;
  buffs: ClubBuff[];
  /** buff type → 加總後的值（公會等級 + 建築 + 時效內的宴會） */
  buffsByType: Record<string, number>;
  buildingBuffs: BuildingBuffs;
  activeBanquet: NonNullable<ClubForBuffs["active_banquet"]> | null;
}

export interface MiningResolveWithGuild extends MiningBuffResolve {
  guildClubLuckBonus: number;
  guildClubQtyBonus: number;
  guildBuildingCdPct: number;
  worldEventCdPct: number;
  foodCdPct: number;
  guildClub: { id: string; name: string; level: number } | null;
}

export interface FishingResolve {
  actualCdMs: number;
  rodCdMs: number;
  roleCdMs: number;
  guildCdPct: number;
  worldCdPct: number;
  foodCdPct: number;
  totalCdPct: number;
}

/** 已握有玩家文件 / 公會 buff 時傳入，避免重複查詢 */
export interface ResolveOpts {
  profile?: MiningProfile | null;
  gc?: GuildClubBuffs | null;
}

// ── 公會共享 buff ────────────────────────────────────
// 讀取使用者所屬公會 + 等級對應的 buff 清單，回傳結構化資料。
// 失敗或無公會 → 回傳空 buffs，呼叫端統一處理。
export async function getGuildClubBuffs(
  client: Client,
  userId: string,
  guildId: string,
): Promise<GuildClubBuffs> {
  const empty: GuildClubBuffs = {
    club: null,
    level: 0,
    buffs: [],
    buffsByType: {},
    buildingBuffs: {},
    activeBanquet: null,
  };
  if (!guildClub.enabled) return empty;
  if (!client.guildClubMembersCollection || !client.guildsClubCollection) return empty;
  const member = await client.guildClubMembersCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  if (!member) return empty;
  const club = (await client.guildsClubCollection
    .findOne({ guild_club_id: member.guild_club_id, disbanded_at: null })
    .catch(() => null)) as ClubForBuffs | null;
  if (!club) return empty;
  const def = guildClub.levels.find((l) => l.level === club.level);
  const buffs: ClubBuff[] = def?.buffs || [];
  const buffsByType: Record<string, number> = {};
  for (const b of buffs) {
    buffsByType[b.type] = (buffsByType[b.type] || 0) + (b.value || 0);
  }
  // 疊加公會建築（礦坑 / 訓練場）buff；倉庫擴建另外處理（容量加成）。
  const fromBuildings = buildingService.buildingsBuffs(club);
  for (const [k, v] of Object.entries(fromBuildings)) {
    buffsByType[k] = (buffsByType[k] || 0) + (v || 0);
  }
  // 公會宴會：時效內把宴會的 buff 加進來，過期就忽略。
  const banquet = club.active_banquet;
  let activeBanquet: GuildClubBuffs["activeBanquet"] = null;
  if (banquet && typeof banquet.expires_at === "number" && banquet.expires_at > Date.now()) {
    for (const b of banquet.buffs || []) {
      buffsByType[b.type] = (buffsByType[b.type] || 0) + (b.value || 0);
    }
    activeBanquet = banquet;
  }
  return {
    club,
    level: club.level,
    buffs,
    buffsByType,
    buildingBuffs: fromBuildings,
    activeBanquet,
  };
}

// ── ATK ───────────────────────────────────────────────
// 目前 = baseAtk + 鎬子加成；未來食物 / 技能 / 活動 buff 在此加分支。
export function atkFromProfile(profile: MiningProfile): number {
  return playerAtk(profile);
}

export async function getEffectiveAtk(
  client: Client,
  userId: string,
  guildId: string,
): Promise<number> {
  const profile = await getOrCreate(client, userId, guildId);
  return atkFromProfile(profile);
}

// ── LUCK / 挖礦數量 / CD ──────────────────────────────
// 沿用 mining/buffResolver.resolve（鎬子 + 藥水 + Twitch + 抖內 + 伺服器加成，已套 luckCap）。
// 公會 luck / qty 加成在這層加總，與 donation / event / food 同列為「luckCap 外」追加。
// opts.profile / opts.gc 省略時自行讀取；連續挖礦已握有玩家文件與（整批穩定的）公會 buff
// 時傳入，避免每次迭代重複 getOrCreate（整份文件讀寫）與公會查詢。
export async function getMiningResolve(
  client: Client,
  userId: string,
  guildId: string,
  member: MemberLike,
  opts: ResolveOpts = {},
): Promise<MiningResolveWithGuild> {
  const profile = opts.profile || (await getOrCreate(client, userId, guildId));
  const base = miningResolve.resolve(profile, member);
  const gc = opts.gc || (await getGuildClubBuffs(client, userId, guildId));
  const guildLuck = gc.buffsByType.mining_luck_pct || 0;
  const guildQty = gc.buffsByType.mining_qty_bonus || 0;
  // 公會建築 mining_cooldown_pct + 世界事件 mining_cooldown_pct
  const buildingCdPct = gc.buffsByType.mining_cooldown_pct || 0;
  const worldBuffs = worldEventBuffs.getCachedBuffs(guildId);
  const worldLuckPct = (worldBuffs.mining_luck_pct || 0) / 100;
  const worldQty = worldBuffs.mining_qty_bonus || 0;
  const worldCdPct = worldBuffs.mining_cooldown_pct || 0;
  const foodCdPct = (getFoodMiningCdBonus(profile) || 0) * 100;
  const totalCdPct = Math.min(70, buildingCdPct + worldCdPct + foodCdPct);
  return {
    ...base,
    luckBonus:
      base.luckBonus + (guildLuck > 0 ? guildLuck : 0) + (worldLuckPct > 0 ? worldLuckPct : 0),
    qtyBonus: base.qtyBonus + (guildQty > 0 ? guildQty : 0) + (worldQty > 0 ? worldQty : 0),
    actualCdMs:
      totalCdPct > 0
        ? Math.max(60000, Math.floor((base.actualCdMs * (100 - totalCdPct)) / 100))
        : base.actualCdMs,
    guildClubLuckBonus: guildLuck,
    guildClubQtyBonus: guildQty,
    guildBuildingCdPct: buildingCdPct,
    worldEventCdPct: worldCdPct,
    foodCdPct,
    guildClub: gc.club
      ? { id: gc.club.guild_club_id, name: gc.club.name, level: gc.level }
      : null,
  };
}

export async function getEffectiveLuck(
  client: Client,
  userId: string,
  guildId: string,
  member: MemberLike,
): Promise<number> {
  return (await getMiningResolve(client, userId, guildId, member)).luckBonus;
}

export async function getEffectiveCdMs(
  client: Client,
  userId: string,
  guildId: string,
  member: MemberLike,
  source = "mine",
): Promise<number | null> {
  if (source === "mine") {
    return (await getMiningResolve(client, userId, guildId, member)).actualCdMs;
  }
  if (source === "fish") {
    return (await getFishingResolve(client, userId, guildId, member)).actualCdMs;
  }
  return null; // 其他來源尚無 CD 減免
}

// ── 釣魚冷卻 ──────────────────────────────────────────
// 固定毫秒（釣竿 + 贊助身分組 + 伺服器加成）先扣，再套百分比（公會建築/等級/宴會 +
// 世界事件 + 食物 buff），最後保底 60 秒。與挖礦同構：存來源、用時即時算，不寫死進 DB。
export function applyFishingCdReduction({
  baseCdMs,
  fixedCdMs,
  cdPct,
}: {
  baseCdMs: number;
  fixedCdMs: number;
  cdPct: number;
}): { actualCdMs: number; totalCdPct: number } {
  let cdMs = (baseCdMs || 0) - (fixedCdMs || 0);
  const totalCdPct = Math.min(70, cdPct || 0);
  if (totalCdPct > 0) cdMs = Math.floor((cdMs * (100 - totalCdPct)) / 100);
  return { actualCdMs: Math.max(60000, cdMs), totalCdPct };
}

// 釣魚冷卻各來源即時解析。供 fishService 套用、/加成 顯示。
// opts.profile / opts.gc 省略時自行讀取；呼叫端已有就傳入避免重複查詢。
export async function getFishingResolve(
  client: Client,
  userId: string,
  guildId: string,
  member: MemberLike,
  opts: ResolveOpts = {},
): Promise<FishingResolve> {
  const profile = opts.profile || (await getOrCreate(client, userId, guildId));
  const gc = opts.gc || (await getGuildClubBuffs(client, userId, guildId));
  const rods: Record<string, { cdReductionMs?: number } | undefined> = fishing.rods;
  const rod = rods[profile.fishing_rod || "bamboo"] || fishing.rods.bamboo;

  // Twitch 的釣魚冷卻減免已改為每日免冷卻次數（見 freeActions.js），比照挖礦。
  const rodCdMs = rod.cdReductionMs || 0;
  const roleCdMs = roleCdPerks.roleCdMs("fish", member);

  const guildCdPct = gc.buffsByType.fishing_cooldown_pct || 0;
  const worldCdPct = worldEventBuffs.getCachedBuffs(guildId).fishing_cooldown_pct || 0;
  const foodCdPct = (getFoodFishingCdBonus(profile) || 0) * 100;

  const { actualCdMs, totalCdPct } = applyFishingCdReduction({
    baseCdMs: fishing.cooldownMs || 0,
    fixedCdMs: rodCdMs + roleCdMs,
    cdPct: guildCdPct + worldCdPct + foodCdPct,
  });

  return { actualCdMs, rodCdMs, roleCdMs, guildCdPct, worldCdPct, foodCdPct, totalCdPct };
}

// ── INCOME 倍率（查詢用，套用仍在 grantCoins）────────────
// 公會 work_income_multiplier 只在 source === "work" 時生效，與其他倍率累乘。
export async function getEffectiveIncomeMultiplier(
  client: Client,
  userId: string,
  guildId: string,
  member: MemberLike,
  source: string,
): Promise<number> {
  const tw = getCoinTwitchSubBonus(member, source)?.multiplier || 1;
  const boost = getCoinServerBoostBonus(member, source)?.multiplier || 1;
  const coinBuff = await getActiveBuffMultiplier(client, userId, guildId, "coin_boost").catch(
    () => 1,
  );
  let guildWork = 1;
  if (source === "work") {
    const gc = await getGuildClubBuffs(client, userId, guildId);
    const v = gc.buffsByType.work_income_multiplier || 0;
    if (v > 0) guildWork = 1 + v;
  }
  return tw * boost * coinBuff * guildWork;
}

// ── SUMMARY（/buff 指令用：列所有來源）──────────────────
export async function summary(
  client: Client,
  userId: string,
  guildId: string,
  member: MemberLike,
) {
  const profile = await getOrCreate(client, userId, guildId);
  const m = miningResolve.resolve(profile, member);
  const [coinBuff, xpBuff, gc] = await Promise.all([
    getActiveBuffMultiplier(client, userId, guildId, "coin_boost").catch(() => 1),
    getActiveBuffMultiplier(client, userId, guildId, "xp_boost").catch(() => 1),
    getGuildClubBuffs(client, userId, guildId),
  ]);
  const guildLuck = gc.buffsByType.mining_luck_pct || 0;
  const guildQty = gc.buffsByType.mining_qty_bonus || 0;
  const guildWork = gc.buffsByType.work_income_multiplier || 0;
  const guildStaminaMax = gc.buffsByType.dungeon_stamina_max || 0;
  const guildBossAtk = gc.buffsByType.boss_atk_pct || 0;
  const guildBossAttackLimitBonus = gc.buffsByType.boss_attack_limit_bonus || 0;
  const guildMiningCdPct = gc.buffsByType.mining_cooldown_pct || 0;
  const guildFishingCdPct = gc.buffsByType.fishing_cooldown_pct || 0;
  const guildDungeonDmgPct = gc.buffsByType.dungeon_damage_pct || 0;
  const guildCritPct = gc.buffsByType.crit_rate_pct || 0;
  const guildBossDmgPct = gc.buffsByType.boss_damage_pct || 0;
  const guildFarmGrowthCutPct = gc.buffsByType.farm_growth_reduction_pct || 0;
  const guildHarvestCoinPct = gc.buffsByType.harvest_coin_pct || 0;
  const guildCookingCritPct = gc.buffsByType.cooking_crit_pct || 0;
  const guildFarmLowTierExtra = gc.buffsByType.farm_low_tier_extra_count || 0;
  const guildEquipMaxDurPct = gc.buffsByType.equipment_max_durability_pct || 0;
  const guildDeepLuckPct = gc.buffsByType.deep_mining_luck_pct || 0;
  const guildRepairDiscountPct = gc.buffsByType.equipment_repair_discount_pct || 0;
  const guildCombatDurSavePct = gc.buffsByType.combat_durability_save_pct || 0;
  const guildWhBonus = gc.club ? buildingService.warehouseCapacityBonus(gc.club) : 0;
  const { actualCdMs: fishingCdMs } = await getFishingResolve(
    client,
    userId,
    guildId,
    member,
    { profile, gc },
  );
  return {
    atk: atkFromProfile(profile),
    luckBonus: m.luckBonus + guildLuck,
    qtyBonus: m.qtyBonus + guildQty,
    deepMiningLuckPct: guildDeepLuckPct,
    miningCdMs: m.actualCdMs,
    fishingCdMs,
    income: {
      twitch: getCoinTwitchSubBonus(member, "mining_sell"),
      serverBoost: getCoinServerBoostBonus(member, "mining_sell"),
      coinBoost: coinBuff,
    },
    xpBoost: xpBuff,
    farmYieldBonus: getFoodFarmYieldBonus(profile),
    events: eventEngine.getActiveEvents().map((e) => {
      // miningQtyBonus 是 eventEngine.getMiningQtyBonus 支援、但目前沒有任何活動配置用到的
      // 效果鍵，所以不能靠 events.json 推型別（推出來只會有現有那四個活動的欄位）。
      const effects: EventMiningEffects = e.effects || {};
      return {
        id: e.id,
        name: e.name,
        luck: Number(effects.miningLuckBonus) || 0,
        qty: Number(effects.miningQtyBonus) || 0,
      };
    }),
    worldEvents: worldEventBuffs.getCachedList(guildId).map((e) => {
      const cfg = worldEvents?.events?.find((c) => c.id === e.event_id);
      return { event_id: e.event_id, label: cfg?.label, ends_at: e.ends_at, buffs: e.buffs };
    }),
    guildClub: gc.club
      ? {
          id: gc.club.guild_club_id,
          name: gc.club.name,
          level: gc.level,
          buffs: gc.buffs,
          miningLuckBonus: guildLuck,
          miningQtyBonus: guildQty,
          workIncomeBonus: guildWork,
          dungeonStaminaMax: guildStaminaMax,
          bossAtkBonus: guildBossAtk,
          bossAttackLimitBonus: guildBossAttackLimitBonus,
          miningCooldownPct: guildMiningCdPct,
          fishingCooldownPct: guildFishingCdPct,
          mineLevel: gc.club.buildings?.mine || 0,
          harborLevel: gc.club.buildings?.harbor || 0,
          dungeonDamagePct: guildDungeonDmgPct,
          critRatePct: guildCritPct,
          bossDamagePct: guildBossDmgPct,
          farmGrowthReductionPct: guildFarmGrowthCutPct,
          harvestCoinPct: guildHarvestCoinPct,
          cookingCritPct: guildCookingCritPct,
          farmLowTierExtraCount: guildFarmLowTierExtra,
          equipmentMaxDurabilityPct: guildEquipMaxDurPct,
          deepMiningLuckPct: guildDeepLuckPct,
          equipmentRepairDiscountPct: guildRepairDiscountPct,
          combatDurabilitySavePct: guildCombatDurSavePct,
          warehouseCapacityBonus: guildWhBonus,
          activeBanquet: gc.activeBanquet || null,
        }
      : null,
  };
}

// ── 依身分組彙整加成（/背包 用：列出各身分組目前提供的 buff）─────────
// 取 member 持有的「最高」Twitch 訂閱身分組對應的 XP 倍率設定。
function xpTwitchSubMultiplier(member: MemberLike): { multiplier: number; name: string | null } {
  const cfg = levelSystem?.twitchSubBonus;
  if (!cfg?.enabled || !hasRoleCache(member)) return { multiplier: 1, name: null };
  let best: { multiplier: number; name: string } | null = null;
  for (const t of cfg.tiers || []) {
    if (!t?.roleId || !(t.multiplier > 1)) continue;
    if (!hasRole(member, t.roleId)) continue;
    if (!best || t.multiplier > best.multiplier) best = t;
  }
  return best ? { multiplier: best.multiplier, name: best.name } : { multiplier: 1, name: null };
}

function xpServerBoostMultiplier(member: MemberLike): { multiplier: number; name: string | null } {
  const cfg = levelSystem?.serverBoostBonus;
  if (!cfg?.enabled || !(cfg.multiplier > 1) || !cfg.roleId) {
    return { multiplier: 1, name: null };
  }
  if (!hasRole(member, cfg.roleId)) return { multiplier: 1, name: null };
  return { multiplier: cfg.multiplier, name: cfg.name || "伺服器加成" };
}

const TIER_LABEL = { tier1: "Tier 1", tier2: "Tier 2", tier3: "Tier 3" } as const;

export interface RoleBuffGroup {
  header: string;
  lines: string[];
}

// 回傳 [{ header, lines: [] }]，列出此成員目前因「身分組」吃到的加成。
// 沒有任何身分組加成則回 []。涵蓋：Twitch 訂閱、伺服器加成（Booster）、贊助。
export async function roleBuffSummary(
  client: Client,
  userId: string,
  guildId: string,
  member: MemberLike,
): Promise<RoleBuffGroup[]> {
  if (!hasRoleCache(member)) return [];
  const groups: RoleBuffGroup[] = [];

  // ── Twitch 訂閱（不帶 source → 不套 appliesTo 過濾，取身分組本身的倍率）──
  const perks = twitchPerks.resolvePerks(member);
  const twCoin = getCoinTwitchSubBonus(member);
  const twXp = xpTwitchSubMultiplier(member);
  if (perks || twCoin.multiplier > 1 || twXp.multiplier > 1) {
    const tierLabel =
      twCoin.name || twXp.name || (perks ? TIER_LABEL[perks.tierKey] : null) || "訂閱者";
    const lines: string[] = [];
    if (twXp.multiplier > 1) lines.push(`📈 經驗 ×${twXp.multiplier}`);
    if (twCoin.multiplier > 1) lines.push(`${MONEY_EMOJI} 金幣 ×${twCoin.multiplier}`);
    if ((perks?.miningLuckBonus ?? 0) > 0)
      lines.push(`🍀 挖礦幸運 +${Math.round((perks?.miningLuckBonus ?? 0) * 100)}%`);
    if ((perks?.dailyFreeMines ?? 0) > 0)
      lines.push(`⚡ 免冷卻挖礦 每日 ${perks?.dailyFreeMines} 次`);
    if ((perks?.dailyFreeFishes ?? 0) > 0)
      lines.push(`🎣 免冷卻釣魚 每日 ${perks?.dailyFreeFishes} 次`);
    if (lines.length) groups.push({ header: `💜 Twitch 訂閱（${tierLabel}）`, lines });
  }

  // ── 伺服器加成（Booster）──
  const sbCoin = getCoinServerBoostBonus(member);
  const sbXp = xpServerBoostMultiplier(member);
  const sbMineCdMs = roleCdPerks.boosterCdMs("mine", member);
  const sbFishCdMs = roleCdPerks.boosterCdMs("fish", member);
  if (sbCoin.multiplier > 1 || sbXp.multiplier > 1 || sbMineCdMs > 0 || sbFishCdMs > 0) {
    const lines: string[] = [];
    if (sbXp.multiplier > 1) lines.push(`📈 經驗 ×${sbXp.multiplier}`);
    if (sbCoin.multiplier > 1) lines.push(`${MONEY_EMOJI} 金幣 ×${sbCoin.multiplier}`);
    if (sbMineCdMs > 0) lines.push(`⏱️ 挖礦冷卻 -${Math.round(sbMineCdMs / 60000)} 分`);
    if (sbFishCdMs > 0) lines.push(`🎣 釣魚冷卻 -${Math.round(sbFishCdMs / 60000)} 分`);
    groups.push({
      header: `🚀 ${sbCoin.name || sbXp.name || boosterPerks?.name || "伺服器加成"}`,
      lines,
    });
  }

  // ── 贊助（Donor / VIP Donor）──
  const hasDonor = hasRole(member, donation?.roleIds?.donor);
  const hasVip = hasRole(member, donation?.roleIds?.vipDonor);
  if (hasDonor || hasVip) {
    let luck = 0;
    let exp = 0;
    try {
      if (client.miningProfilesCollection) {
        const profile = await getOrCreate(client, userId, guildId);
        exp = profile.donation_luck_expires_at
          ? new Date(profile.donation_luck_expires_at).getTime()
          : 0;
        if (exp > Date.now()) luck = profile.donation_luck_bonus || 0;
      }
    } catch {
      /* 讀不到 profile 就只顯示身分組本身 */
    }
    const lines =
      luck > 0
        ? [`🍀 挖礦幸運 +${Math.round(luck * 100)}%（<t:${Math.floor(exp / 1000)}:R>）`]
        : [];
    const donationMineCdMs = roleCdPerks.donationCdMs("mine", member);
    if (donationMineCdMs > 0)
      lines.push(`⏱️ 挖礦冷卻 -${Math.round(donationMineCdMs / 60000)} 分`);
    const donationFishCdMs = roleCdPerks.donationCdMs("fish", member);
    if (donationFishCdMs > 0)
      lines.push(`🎣 釣魚冷卻 -${Math.round(donationFishCdMs / 60000)} 分`);
    if (lines.length === 0) lines.push("・專屬身分組與外觀");
    groups.push({ header: `💖 ${hasVip ? "VIP 贊助者" : "贊助者"}`, lines });
  }

  return groups;
}
