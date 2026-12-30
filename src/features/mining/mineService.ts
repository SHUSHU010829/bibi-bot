import { DateTime } from "luxon";
import type { Client } from "discord.js";
import { mining, craft, fishing } from "../../config";
import {
  getOrCreate,
  backpackCapacity,
  backpackUsed,
  ORE_KEYS,
  isBatchPassActive,
} from "./miningProfile";
import * as dropTable from "./dropTable";
import * as freeActions from "./freeActions";
import * as unifiedBuffResolver from "../buff/buffResolver";
import * as encounterService from "./encounterService";
import { consumeMineLuckUse, formatFoodBuffLines } from "../fishing/cookService";
import grantCoins = require("../economy/grantCoins");
import grantActivityXp = require("../leveling/grantActivityXp");
import { priceOf } from "./overflowConfirm";
import * as buildingService from "../guildClub/buildingService";
import type { BuildingBuffs } from "../guildClub/buildingService";
import {
  EQUIP_SLOTS,
  MIN_BASE_WITH_BONUS,
  baseWithBonus,
  bonusOf,
  effectiveMaxOf,
  slotEquipped,
} from "./equipDurability";
import type { EquipSlot } from "./equipDurability";
import { bestRepairTool } from "./repairTools";
import type { RepairToolDef } from "./repairTools";
import * as bus from "../eventBus";

// 魚類定義表只留這一份（原本兩支修復函式各自 require config 取一次）
const fishDefs = (fishing?.fish || {}) as unknown as Record<string, unknown>;
import type { MiningProfile, MiningProfileDoc, MineLog } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";
import type { MatchKeysAndValues } from "mongodb";
import logger = require("../../utils/logger");

/** profile 的 $set / $inc 累積物件（欄位多為動態路徑） */
type ProfileSet = {
  -readonly [K in keyof MatchKeysAndValues<MiningProfileDoc>]: MatchKeysAndValues<MiningProfileDoc>[K];
};
type ProfileInc = Record<string, number>;

/** activateBatchPass 的回傳聯集（按鈕處理器靠 ok / reason 收斂） */
type ActivateBatchPassResult =
  | { ok: false; reason: "disabled" | "no_pass" | "retry" }
  | { ok: false; reason: "already_active"; expiresAt: number }
  | { ok: true; expiresAt: number; passesLeft: number };

/** 修復成本：材料 key → 數量 */
type RepairCost = Record<string, number>;
/** craft.json 的配方（這支只讀 id / result / materials） */
interface CraftRecipeLike {
  id?: string;
  result?: { type?: string; id?: string };
  materials?: Record<string, number>;
}

/** 連續挖礦專用的批次共用狀態（單次挖礦不傳） */
interface MineBatchCtx {
  gc?: unifiedBuffResolver.GuildClubBuffs | null;
  logSink?: MineLog[];
  deferXp?: boolean;
}

/** 連續挖礦的彙總結果；backpack* / pickaxe / durabilityAfter 於逐輪補上 */
interface MineBatchAgg {
  ok: true;
  requested: number;
  maxCount: number;
  performed: number;
  ticketsSpent: number;
  freeMinesSpent: number;
  stoppedNoTicket: boolean;
  freeExhausted: boolean;
  lastCdMs: number;
  ores: Record<string, number>;
  overflowOres: Record<string, number>;
  overflowCoins: number;
  stonesMined: number;
  diamondQty: number;
  diamondActions: number;
  rareActions: number;
  oreActionCounts: Record<string, number>;
  encounterDiamond: number;
  encounters: { name: string; emoji: string; body: string }[];
  durabilityBroke: boolean;
  pickaxeBrokeFrom: string | null;
  stoppedLowDurability: boolean;
  lowDurabilityPickaxe: string | null;
  repairTool: ReturnType<typeof bestRepairTool>;
  stoppedEarly: boolean;
  newCooldownAt: number;
  mineCountTotal: number;
  xpGained: number;
  backpackCap?: number;
  backpackUsed?: number;
  backpackFree?: number;
  pickaxe?: string | null;
  durabilityAfter?: number | null;
  appraisal?: { qty: number; ts: number; feePerStone: number };
}

/** mine() 結果物件在組好之後才補上的欄位 */
interface MineResultExtras {
  appraisal?: { qty: number; ts: number; feePerStone: number };
  encounter?: { name: string; emoji: string; body: string };
  encounterDiamond?: number;
}

// 鎬子有效耐久上限：DB 只存原始 base，鐵匠鋪加成讀取時才換算。
const effectivePickaxeMax = (
  client: Client,
  userId: string,
  guildId: string,
  profile: MiningProfile
) =>
  buildingService
    .getEquipmentMaxDurabilityPct(client, userId, guildId)
    .then((pct) => effectiveMaxOf(profile, "pickaxe", pct));

// 啟用一張連續通行證：扣一張、寫入 expires_at（同時解鎖連續挖礦與連續釣魚）。
// 已在生效中則不重複啟用（避免浪費）。isBatchPassActive 定義於 miningProfile（挖礦／釣魚共用）。
export async function activateBatchPass(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string }
): Promise<ActivateBatchPassResult> {
  if (!client.miningProfilesCollection) return { ok: false as const, reason: "disabled" as const };
  const profile = await getOrCreate(client, userId, guildId);
  const now = Date.now();
  if ((profile.batch_pass_expires_at || 0) > now) {
    return {
      ok: false as const,
      reason: "already_active" as const,
      expiresAt: profile.batch_pass_expires_at as number,
    };
  }
  if ((profile.batch_pass_count || 0) < 1) {
    return { ok: false as const, reason: "no_pass" as const };
  }
  const durationMs = mining?.batch?.passDurationMs || 3600000;
  const expiresAt = now + durationMs;
  const res = await client.miningProfilesCollection.updateOne(
    {
      userId,
      guildId,
      batch_pass_count: { $gte: 1 },
      $or: [{ batch_pass_expires_at: { $lte: now } }, { batch_pass_expires_at: { $exists: false } }],
    },
    { $inc: { batch_pass_count: -1 }, $set: { batch_pass_expires_at: expiresAt, updatedAt: new Date() } },
  );
  if (res.modifiedCount === 0) return { ok: false as const, reason: "retry" as const };
  const after = await client.miningProfilesCollection
    .findOne({ userId, guildId }, { projection: { batch_pass_count: 1 } })
    .catch(() => null);
  return { ok: true as const, expiresAt, passesLeft: after?.batch_pass_count || 0 };
}

// 執行一次挖礦。回傳結果物件交由指令層呈現（含彩虹石公告與耐久 DM 所需資料）。
// allowOverflow=true：背包滿時不擋；roll 出的礦能放多少放多少，溢出折成系統收購價金幣。
// batchCtx（連續挖礦專用，單次挖礦不傳）：
//   { gc }        — 整批共用、預先算好的公會 buff，避免每輪重查公會
//   { logSink }   — 收集本輪 mineLog，由批次結束後一次 insertMany
//   { deferXp }   — 不逐輪授予經驗，只 roll 出基礎值放進 result.xpBase，由批次匯總後一次授予
export async function mine(
  client: Client,
  {
    userId,
    guildId,
    member,
    username,
    allowOverflow = false,
    batchCtx = null,
  }: {
    userId: string;
    guildId: string;
    member?: MemberLike;
    username?: string;
    allowOverflow?: boolean;
    batchCtx?: MineBatchCtx | null;
  }
) {
  if (!mining?.enabled) return { ok: false as const, reason: "disabled" as const };
  if (!client.miningProfilesCollection) return { ok: false as const, reason: "disabled" as const };

  const profile = await getOrCreate(client, userId, guildId);
  const now = Date.now();

  // 冷卻中：Twitch 訂閱者先吃每日免冷卻次數（免費、不動冷卻），用完才回冷卻錯誤。
  const onCooldown = (profile.mine_cooldown_at || 0) > now;
  const free = freeActions.resolve("mine", profile, member);
  const cooldownResult = async () => {
    const today = DateTime.now().setZone("Asia/Taipei").toISODate();
    const dailyLimit = mining?.cdTicketDailyUseLimit || 0;
    const usedToday =
      profile.cd_ticket_used_date === today ? profile.cd_ticket_used_count || 0 : 0;
    const cdCap = backpackCapacity(profile, mining);
    const cdUsed = backpackUsed(profile);
    return {
      ok: false as const,
      reason: "cooldown" as const,
      remainingMs: profile.mine_cooldown_at - now,
      readyAt: profile.mine_cooldown_at,
      cdTickets: profile.cd_ticket_count || 0,
      cdTicketUsedToday: usedToday,
      cdTicketDailyLimit: dailyLimit,
      cdTicketReductionMs: mining?.cdTicketReductionMs || 0,
      freeMineLimit: free.limit,
      freeMineLeft: 0,
      pickaxe: profile.pickaxe,
      pickaxeDurability: profile.pickaxe_durability,
      pickaxeMaxDurability: await effectivePickaxeMax(client, userId, guildId, profile),
      backpackCap: cdCap,
      backpackUsed: cdUsed,
      backpackFree: Math.max(0, cdCap - cdUsed),
    };
  };
  if (onCooldown && free.left <= 0) return cooldownResult();

  const cap = backpackCapacity(profile, mining);
  const used = backpackUsed(profile);
  if (used >= cap && !allowOverflow) {
    return { ok: false as const, reason: "backpack_full" as const, used, cap };
  }

  // 額度真正扣在這裡：背包滿等前置檢查都過了才扣，避免白白吃掉一次。
  const usedFreeMine = onCooldown && (await freeActions.claim(client, userId, guildId, free));
  if (onCooldown && !usedFreeMine) return cooldownResult();

  const buff = await unifiedBuffResolver.getMiningResolve(
    client,
    userId,
    guildId,
    member,
    { profile, gc: batchCtx?.gc }
  );
  // 權重表恆有項目，roll() 不會回 null
  const ore = dropTable.roll(buff.luckBonus) as string;
  let qty = dropTable.randQty(ore, buff.qtyBonus);

  // 背包空間配置：能塞多少塞多少，溢出依模式決定（folder/丟棄）
  const space = Math.max(0, cap - used);
  let overflowQty = 0;
  if (qty > space) {
    if (allowOverflow) {
      overflowQty = qty - space;
      qty = space;
    } else {
      qty = space;
    }
  }
  const overflowCoins = overflowQty > 0 ? priceOf(ore) * overflowQty : 0;

  // 免冷卻次數是「無視冷卻插隊挖一次」，原本的冷卻繼續跑，不被這次挖礦重設。
  const newCooldownAt = usedFreeMine ? profile.mine_cooldown_at : now + buff.actualCdMs;

  const inc: ProfileInc = {
    mine_count_total: 1,
  };
  if (qty > 0) {
    inc[`backpack.${ore}`] = qty;
    inc[`lifetime_ore.${ore}`] = qty;
  }
  if (buff.consume.usePotion) inc.luck_potion_uses = -1;

  const set: ProfileSet = { mine_cooldown_at: newCooldownAt, updatedAt: new Date() };

  // 賭石（鑑定師）：只有「剛挖到石頭那一次」能賭。每次挖礦都覆寫 pending_appraisal——
  // 挖到石頭就記下本次數量與時間戳，挖到別的礦則清為 null，確保只認最新一次挖礦。
  const sa = mining?.stoneAppraisal;
  const appraisalEligible = !!(sa?.enabled && ore === "stone" && qty > 0);
  set.pending_appraisal = appraisalEligible ? { qty, ts: now } : null;

  // 耐久：非木鎬且有耐久值才消耗；歸 0 退回木鎬
  let durabilityBroke = false;
  let durabilityAfter: number | null = null;
  let durabilityWarnCrossed: "critical" | "low" | null = null;
  const hasDurability =
    profile.pickaxe !== "wood" && typeof profile.pickaxe_durability === "number";
  if (hasDurability) {
    const before = profile.pickaxe_durability as number;
    durabilityAfter = before - 1;
    if (durabilityAfter <= 0) {
      durabilityBroke = true;
      durabilityAfter = null;
      set.pickaxe = "wood";
      set.pickaxe_durability = null;
      set.pickaxe_max_durability = null;
    } else {
      inc.pickaxe_durability = -1;
      const warn = mining?.durabilityWarn || {};
      if (typeof warn.critical === "number" && before > warn.critical && durabilityAfter <= warn.critical) {
        durabilityWarnCrossed = "critical";
      } else if (typeof warn.low === "number" && before > warn.low && durabilityAfter <= warn.low) {
        durabilityWarnCrossed = "low";
      }
    }
  }

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: set }
  );

  if (overflowCoins > 0) {
    await grantCoins(client, {
      userId, guildId, username,
      amount: overflowCoins,
      source: "mine_overflow",
      member,
      meta: { ore, overflowQty, deliveredQty: qty },
    }).catch((e) => logger.error(`mine overflow grantCoins: ${e}`));
  }

  if (client.mineLogsCollection) {
    const logDoc = { user_id: userId, guild_id: guildId, ore, qty: qty + overflowQty, ts: new Date() };
    // 連續挖礦：交由批次結束後一次 insertMany；單次挖礦：fire-and-forget，不阻塞回覆。
    if (batchCtx?.logSink) {
      batchCtx.logSink.push(logDoc);
    } else {
      client.mineLogsCollection
        .insertOne(logDoc)
        .catch((e) => logger.error(`insert mine log: ${e}`));
    }
  }

  // 食物 buff：若 mine_luck uses 型 buff 生效，異步消耗一次使用次數
  if (buff.foodLuckBonus > 0) {
    consumeMineLuckUse(client, userId, guildId, profile).catch(() => {});
  }

  const backpackUsedAfter = used + (ORE_KEYS.includes(ore) ? qty : 0);

  // 連續挖礦：只 roll 出基礎經驗，批次匯總後一次授予；單次挖礦：照常即時授予。
  let xpGained = 0;
  let xpBase = 0;
  if (batchCtx?.deferXp) {
    xpBase = grantActivityXp.roll("mine");
  } else {
    xpGained = await grantActivityXp(client, "mine", {
      userId,
      guildId,
      username,
      member,
      meta: { ore },
    });
  }

  const base = {
    ok: true as const,
    ore,
    qty,
    xpGained,
    xpBase,
    overflowQty,
    overflowCoins,
    buff,
    foodBuffLines: formatFoodBuffLines(profile, "mine"),
    newCooldownAt,
    usedFreeMine,
    freeMineLimit: free.limit,
    freeMineLeft: usedFreeMine ? free.left - 1 : free.left,
    pickaxeBefore: profile.pickaxe,
    durabilityBroke,
    durabilityAfter,
    durabilityWarnCrossed,
    luckPotionLeft: Math.max(
      0,
      (profile.luck_potion_uses || 0) - (buff.consume.usePotion ? 1 : 0),
    ),
    mineCountTotal: (profile.mine_count_total || 0) + 1,
    backpackCap: cap,
    backpackUsed: backpackUsedAfter,
    backpackFree: Math.max(0, cap - backpackUsedAfter),
  };
  const result: typeof base & MineResultExtras = base;

  // 提供指令層組「找鑑定師賭石」按鈕所需資訊（ts 要與寫入 DB 的 pending_appraisal 一致）
  if (appraisalEligible) {
    result.appraisal = { qty, ts: now, feePerStone: sa.feePerStone || 0 };
  }

  // 突發事件（戰鬥擴充）：採集後以一定機率觸發。會自行寫庫，可能翻倍 / 損失本次掉落、
  // 清除冷卻、或觸發怪物突襲（用玩家武器自動結算）。
  const enc = await encounterService
    .trigger(client, {
      context: "mining",
      userId,
      guildId,
      member,
      username,
      baseResult: result,
    })
    .catch(() => null);
  if (enc) {
    if (typeof enc.patch?.newCooldownAt === "number") {
      result.newCooldownAt = enc.patch.newCooldownAt;
    }
    result.encounter = { name: enc.name, emoji: enc.emoji, body: enc.body };
    if (enc.diamondGained > 0) result.encounterDiamond = enc.diamondGained;
  }

  // 世界事件觸發 roll：fire-and-forget，不阻塞主流程
  require("../worldEvent/worldEventService")
    .rollTrigger(client, guildId, "mining_drop", { ore })
    .catch(() => {});

  bus.emit("mine.done", {
    userId,
    guildId,
    ore,
    qty,
    mineCountTotal: result.mineCountTotal,
  });
  if (qty > 0) {
    bus.emit("item.gained", {
      userId,
      guildId,
      itemType: "ore",
      itemId: ore,
      qty,
      source: "mine",
    });
  }

  // 賭石只能賭「這次挖到還留著的石頭」。突發事件可能扣掉本次剛挖到的石頭（lose_ore），
  // 用挖礦前後背包石頭數差回推還剩幾顆屬於這次挖到的，同步修正 pending 與按鈕顯示，
  // 避免按鈕標 2 顆但實際只能賭 1 顆、或舊存量被誤算進賭石範圍。
  // 連續挖礦：pending 由批次結束時依整批石頭數重算並覆寫，這裡的逐輪修正是白工，直接跳過。
  if (appraisalEligible && !batchCtx) {
    const after = await client.miningProfilesCollection.findOne(
      { userId, guildId },
      { projection: { "backpack.stone": 1 } }
    );
    const stoneBefore = profile.backpack?.stone || 0;
    const stoneAfter = after?.backpack?.stone || 0;
    const effectiveQty = Math.max(0, Math.min(qty, stoneAfter - stoneBefore));
    if (effectiveQty !== qty) {
      if (effectiveQty > 0) {
        await client.miningProfilesCollection.updateOne(
          { userId, guildId, "pending_appraisal.ts": now },
          { $set: { "pending_appraisal.qty": effectiveQty, updatedAt: new Date() } }
        );
        result.appraisal!.qty = effectiveQty;
      } else {
        await client.miningProfilesCollection.updateOne(
          { userId, guildId, "pending_appraisal.ts": now },
          { $set: { pending_appraisal: null, updatedAt: new Date() } }
        );
        delete result.appraisal;
      }
    }
  }

  return result;
}

// 連續挖礦（批次）：一次挖 count 次，省去逐次點按。
// 資源模型：第一次免費（照常需已過冷卻），之後每次消耗 1 張 CD 縮短券。
// 實作採「重用單次 mine()」：每次迭代前清掉上一次設下的冷卻並扣一張券，
// 讓 mine() 通過自身冷卻檢查。所有加成、突發事件、耐久、掉落都沿用單次邏輯，不另寫死。
// 工具（鎬子）中途壞掉 → 立即停止、不再扣券（未用到的券自然保留）。
// 石頭統一在最後匯總成一筆 pending_appraisal，讓玩家一次決定要賭幾顆。
export async function mineBatch(
  client: Client,
  {
    userId,
    guildId,
    member,
    username,
    count,
    onProgress,
  }: {
    userId: string;
    guildId: string;
    member?: MemberLike;
    username?: string;
    count?: number;
    onProgress?: (p: {
      performed: number;
      requested: number;
      ticketsSpent: number;
      ores: Record<string, number>;
      step: { n: number; ore: string; qty: number; overflow: number };
    }) => Promise<unknown>;
  }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }
  const bcfg = mining?.batch || {};
  if (!bcfg.enabled) return { ok: false as const, reason: "disabled" as const };

  const profile = await getOrCreate(client, userId, guildId);
  const now = Date.now();

  const unlockLevel = bcfg.unlockLevel || 0;
  if (unlockLevel > 0 && !isBatchPassActive(profile)) {
    const userLevel = await client.userLevelsCollection
      ?.findOne({ userId, guildId })
      .catch(() => null);
    const lvl = userLevel?.level ?? 0;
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

  // CD 縮短券照常規：一張少 cdTicketReductionMs（預設 30 分）。連續挖礦時，每次挖礦前
  // 若還在冷卻中，就依「剩餘冷卻 ÷ 每張券縮短量」無條件進位算出要花幾張券把冷卻清掉再挖。
  // 例：冷卻 1 小時 → 2 張券；2 小時 → 4 張券。已可挖（無冷卻）則免券直接挖。
  const reductionMs = mining?.cdTicketReductionMs || 1800000;
  const maxCount = Math.max(1, bcfg.maxCount || 1);
  const requested = Math.min(Math.max(1, Math.floor(count || 1)), maxCount);
  const initiallyOnCooldown = (profile.mine_cooldown_at || 0) > now;

  const agg: MineBatchAgg = {
    ok: true as const,
    requested,
    maxCount,
    performed: 0,
    ticketsSpent: 0,
    freeMinesSpent: 0,
    stoppedNoTicket: false,
    freeExhausted: false,
    lastCdMs: 0,
    ores: {},
    overflowOres: {},
    overflowCoins: 0,
    stonesMined: 0,
    diamondQty: 0,
    diamondActions: 0,
    rareActions: 0,
    oreActionCounts: {},
    encounterDiamond: 0,
    encounters: [],
    durabilityBroke: false,
    pickaxeBrokeFrom: null,
    stoppedLowDurability: false,
    lowDurabilityPickaxe: null,
    repairTool: null,
    stoppedEarly: false,
    newCooldownAt: now,
    mineCountTotal: profile.mine_count_total || 0,
    xpGained: 0,
  };
  const RARE = new Set(["iron", "gold", "diamond"]);

  // 整批共用：公會 buff（整批期間玩家公會狀態穩定）預先算一次，逐輪傳入避免重查；
  // mineLog 收集後一次 insertMany；經驗只 roll 不授予，最後匯總一次授予。
  const gc = await unifiedBuffResolver
    .getGuildClubBuffs(client, userId, guildId)
    .catch(() => null);
  const logSink: MineLog[] = [];
  let xpBaseSum = 0;
  const batchCtx = { gc, logSink, deferXp: true };

  for (let i = 0; i < requested; i++) {
    // 讀當前冷卻、券數、鎬子耐久與維修工具庫存
    const cur = await client.miningProfilesCollection.findOne(
      { userId, guildId },
      {
        projection: {
          mine_cooldown_at: 1,
          cd_ticket_count: 1,
          free_mine_used_date: 1,
          free_mine_used_count: 1,
          pickaxe: 1,
          pickaxe_durability: 1,
          repair_tools: 1,
        },
      },
    );

    // 保護性中止：若這把鎬子再挖一次就會斷（耐久 ≤ 1），在斷掉前先停、不做這一次，
    // 讓鎬子留在耐久 1、不退回木鎬。玩家自己決定要修還是手動挖最後一下。
    if (
      cur?.pickaxe &&
      cur.pickaxe !== "wood" &&
      typeof cur.pickaxe_durability === "number" &&
      cur.pickaxe_durability <= 1
    ) {
      agg.stoppedLowDurability = true;
      agg.lowDurabilityPickaxe = cur.pickaxe;
      agg.repairTool = bestRepairTool(cur.repair_tools);
      agg.stoppedEarly = true;
      break;
    }

    const remaining = (cur?.mine_cooldown_at || 0) - Date.now();
    let spentThisIter = 0;
    // 訂閱者的免冷卻次數比券便宜，還有額度就不動券——交給 mine() 自己扣。
    const freeNow =
      remaining > 0 ? freeActions.resolve("mine", cur as MiningProfile, member) : null;
    if (remaining > 0 && freeNow && freeNow.left <= 0) {
      const need = Math.ceil(remaining / reductionMs);
      if ((cur?.cd_ticket_count || 0) < need) {
        agg.stoppedNoTicket = true;
        agg.freeExhausted = freeNow.limit > 0;
        break;
      }
      const res = await client.miningProfilesCollection.updateOne(
        { userId, guildId, cd_ticket_count: { $gte: need } },
        { $inc: { cd_ticket_count: -need }, $set: { mine_cooldown_at: 0, updatedAt: new Date() } },
      );
      if (res.modifiedCount === 0) {
        agg.stoppedNoTicket = true;
        agg.freeExhausted = freeNow.limit > 0;
        break;
      }
      spentThisIter = need;
      agg.ticketsSpent += need;
    }

    const r = await mine(client, { userId, guildId, member, username, allowOverflow: true, batchCtx });
    if (!r.ok) {
      // 這次沒挖成：把剛扣的券退回
      if (spentThisIter > 0) {
        await client.miningProfilesCollection
          .updateOne({ userId, guildId }, { $inc: { cd_ticket_count: spentThisIter } })
          .catch(() => {});
        agg.ticketsSpent -= spentThisIter;
      }
      break;
    }

    agg.performed++;
    if (r.usedFreeMine) agg.freeMinesSpent++;
    xpBaseSum += r.xpBase || 0;
    if (r.buff?.actualCdMs) agg.lastCdMs = r.buff.actualCdMs;
    agg.newCooldownAt = r.newCooldownAt;
    agg.mineCountTotal = r.mineCountTotal;
    agg.backpackCap = r.backpackCap;
    agg.backpackUsed = r.backpackUsed;
    agg.backpackFree = r.backpackFree;
    agg.pickaxe = r.pickaxeBefore;
    agg.durabilityAfter = r.durabilityAfter;

    if (r.qty > 0) {
      agg.ores[r.ore] = (agg.ores[r.ore] || 0) + r.qty;
      if (r.ore === "stone") agg.stonesMined += r.qty;
      if (r.ore === "diamond") agg.diamondQty += r.qty;
    }
    if (r.overflowQty > 0) {
      agg.overflowOres[r.ore] = (agg.overflowOres[r.ore] || 0) + r.overflowQty;
      agg.overflowCoins += r.overflowCoins || 0;
    }
    agg.oreActionCounts[r.ore] = (agg.oreActionCounts[r.ore] || 0) + 1;
    if (RARE.has(r.ore)) agg.rareActions++;
    if (r.ore === "diamond") agg.diamondActions++;
    if (r.encounterDiamond) agg.encounterDiamond += r.encounterDiamond;
    if (r.encounter) agg.encounters.push(r.encounter);

    if (onProgress) {
      await onProgress({
        performed: agg.performed,
        requested,
        ticketsSpent: agg.ticketsSpent,
        ores: agg.ores,
        step: { n: agg.performed, ore: r.ore, qty: r.qty, overflow: r.overflowQty || 0 },
      }).catch(() => {});
    }

    if (r.durabilityBroke) {
      agg.durabilityBroke = true;
      agg.pickaxeBrokeFrom = r.pickaxeBefore;
      agg.stoppedEarly = true;
      break;
    }
  }

  // 本批 mineLog 一次寫入（fire-and-forget，不阻塞結算）
  if (client.mineLogsCollection && logSink.length > 0) {
    client.mineLogsCollection
      .insertMany(logSink, { ordered: false })
      .catch((e) => logger.error(`insert mine logs (batch): ${e}`));
  }

  // 整批經驗一次授予：等同逐次授予的總量，但只打一次 UserLevels，升級 / 金幣獎勵照常結算。
  if (xpBaseSum > 0) {
    agg.xpGained = await grantActivityXp(client, "mine", {
      userId,
      guildId,
      username,
      member,
      amount: xpBaseSum,
      meta: { batch: true, count: agg.performed },
    });
  }

  // 石頭匯總成單一 pending_appraisal（覆寫單次 mine() 留下的最後一筆），
  // 讓玩家在結算後一次決定要賭幾顆。上限吃 stoneAppraisal.maxBatch。
  if (agg.stonesMined > 0) {
    const sa = mining?.stoneAppraisal || {};
    // 連續挖礦可賭「這批挖到的所有石頭」，用獨立上限（不受碎石合成的 maxBatch 50 夾住）
    const apprCap = sa.batchMaxStones || sa.maxBatch || 0;
    const eligible = apprCap > 0 ? Math.min(agg.stonesMined, apprCap) : agg.stonesMined;
    if (sa.enabled && eligible > 0) {
      const ts = now;
      await client.miningProfilesCollection.updateOne(
        { userId, guildId },
        { $set: { pending_appraisal: { qty: eligible, ts, synthetic: false }, updatedAt: new Date() } },
      );
      agg.appraisal = { qty: eligible, ts, feePerStone: sa.feePerStone || 0 };
    }
  } else {
    // 這批沒挖到石頭：清掉單次 mine() 可能留下的過期 pending，避免殘留按鈕
    await client.miningProfilesCollection
      .updateOne({ userId, guildId }, { $set: { pending_appraisal: null, updatedAt: new Date() } })
      .catch(() => {});
  }

  if (agg.performed === 0) {
    if (agg.stoppedLowDurability) {
      return {
        ok: false as const,
        reason: "low_durability" as const,
        pickaxe: agg.lowDurabilityPickaxe,
        repairTool: agg.repairTool,
      };
    }
    return {
      ok: false as const,
      reason: initiallyOnCooldown ? ("cooldown_no_ticket" as const) : ("nothing" as const),
      readyAt: profile.mine_cooldown_at,
      free: freeActions.resolve("mine", profile, member),
    };
  }
  return agg;
}

// 冷卻中主動使用一張 CD 縮短券：直接縮短目前的挖礦冷卻。
// 縮短量為 mining.cdTicketReductionMs（預設 30 分），不足則直接歸零（立即可挖）。
// 用條件式 updateOne 保證原子性，避免並發點按重複扣券。
export async function useCdTicket(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const profile = await getOrCreate(client, userId, guildId);
  const now = Date.now();

  if ((profile.cd_ticket_count || 0) <= 0) {
    return { ok: false as const, reason: "no_ticket" as const };
  }
  if ((profile.mine_cooldown_at || 0) <= now) {
    return { ok: false as const, reason: "not_in_cooldown" as const };
  }

  // 每日使用上限（依 Asia/Taipei 跨日重置）
  const today = DateTime.now().setZone("Asia/Taipei").toISODate();
  const dailyLimit = mining?.cdTicketDailyUseLimit || 0;
  const usedToday =
    profile.cd_ticket_used_date === today ? profile.cd_ticket_used_count || 0 : 0;
  if (dailyLimit > 0 && usedToday >= dailyLimit) {
    return { ok: false as const, reason: "daily_limit" as const, limit: dailyLimit };
  }

  const reductionMs = mining?.cdTicketReductionMs || 0;
  const newCooldownAt = Math.max(now, profile.mine_cooldown_at - reductionMs);
  const clearedToReady = newCooldownAt <= now;

  // 原子更新：扣券 + 縮短冷卻 + 累計當日使用數（跨日自動歸零後再 +1）
  const res = await client.miningProfilesCollection.updateOne(
    {
      userId,
      guildId,
      cd_ticket_count: { $gte: 1 },
      mine_cooldown_at: { $gt: now },
    },
    [
      {
        $set: {
          cd_ticket_count: { $add: ["$cd_ticket_count", -1] },
          mine_cooldown_at: newCooldownAt,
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
    ]
  );

  // 並發情況下沒改到任何文件：可能券剛被用掉或冷卻已結束，請重試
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
    pickaxe: profile.pickaxe,
    pickaxeDurability: profile.pickaxe_durability,
    pickaxeMaxDurability: await effectivePickaxeMax(client, userId, guildId, profile),
  };
}

// 依當前鎬子的合成配方計算材料修復所需材料。
// 成本 = 合成配方礦石各取一半（ceil），加固定 石頭×20、煤炭×10。
// 回傳 { stone: N, coal: N, iron?: N, gold?: N, diamond?: N } 或 null（木鎬）。
// bottleneck 級材料：修理時跳過（傳說碎片極稀缺、熔岩魚需 Lv.40 + 通關 10 次解鎖）
const REPAIR_SKIP_MATERIALS = new Set(["legendary_fragment", "lava_fish"]);

// 公會鐵匠鋪：對 cost 套整數百分比折扣，最低 1 個。
// 折扣為 0 / null 時直接回原 cost。
export function applyRepairDiscount(
  cost: RepairCost | null,
  pct: number | null | undefined
): RepairCost | null {
  if (!cost) return null;
  const p = Number(pct) || 0;
  if (p <= 0) return cost;
  const out: RepairCost = {};
  for (const [mat, qty] of Object.entries(cost)) {
    out[mat] = Math.max(1, Math.ceil(qty * (1 - p / 100)));
  }
  return out;
}

export function getPickaxeRepairCost(profile: MiningProfile | null | undefined): RepairCost | null {
  const { craft } = require("../../config");
  const pickaxeId = profile?.pickaxe;
  if (!pickaxeId || pickaxeId === "wood") return null;
  const recipeId = `pickaxe_${pickaxeId}`;
  const recipe = ((craft?.recipes || []) as unknown as CraftRecipeLike[]).find((r) => r.id === recipeId);
  if (!recipe) return null;
  // 固定基底加 iron 5，讓鑽石鎬也吃鐵（鐵礦全階級 sink）
  const cost: RepairCost = { stone: 20, coal: 10, iron: 5 };
  for (const [mat, qty] of Object.entries(recipe.materials || {})) {
    if (mat === "coal") continue;
    cost[mat] = (cost[mat] || 0) + Math.ceil(qty / 2);
  }
  return cost;
}

export function getWeaponRepairCost(profile: MiningProfile | null | undefined): RepairCost | null {
  const { craft } = require("../../config");
  const weaponId = profile?.weapon;
  if (!weaponId || weaponId === "fist") return null;
  const recipe = ((craft?.recipes || []) as unknown as CraftRecipeLike[]).find(
    (r) => r.result?.type === "weapon" && r.result?.id === weaponId
  );
  if (!recipe) return null;
  const cost: RepairCost = { stone: 20, coal: 10, iron: 5 };
  for (const [mat, qty] of Object.entries(recipe.materials || {})) {
    if (mat === "coal") continue;
    if (REPAIR_SKIP_MATERIALS.has(mat)) continue;
    cost[mat] = (cost[mat] || 0) + Math.ceil(qty / 2);
  }
  return cost;
}

export function getRodRepairCost(profile: MiningProfile | null | undefined): RepairCost | null {
  const { craft } = require("../../config");
  const rodId = profile?.fishing_rod;
  if (!rodId || rodId === "bamboo") return null;
  const recipe = ((craft?.recipes || []) as unknown as CraftRecipeLike[]).find(
    (r) => r.result?.type === "rod" && r.result?.id === rodId
  );
  if (!recipe) return null;
  const cost: RepairCost = { stone: 20, coal: 10, iron: 5 };
  for (const [mat, qty] of Object.entries(recipe.materials || {})) {
    if (mat === "coal") continue;
    if (REPAIR_SKIP_MATERIALS.has(mat)) continue;
    cost[mat] = (cost[mat] || 0) + Math.ceil(qty / 2);
  }
  return cost;
}

export function getShieldRepairCost(profile: MiningProfile | null | undefined): RepairCost | null {
  const { craft } = require("../../config");
  const shieldId = profile?.shield;
  if (!shieldId) return null;
  const recipe = ((craft?.recipes || []) as unknown as CraftRecipeLike[]).find(
    (r) => r.result?.type === "shield" && r.result?.id === shieldId
  );
  if (!recipe) return null;
  const cost: RepairCost = { stone: 20, coal: 10, iron: 5 };
  for (const [mat, qty] of Object.entries(recipe.materials || {})) {
    if (mat === "coal") continue;
    if (REPAIR_SKIP_MATERIALS.has(mat)) continue;
    cost[mat] = (cost[mat] || 0) + Math.ceil(qty / 2);
  }
  return cost;
}

// 劣質磨石：補滿耐久、上限 -10、扣一顆。四種裝備規則一致，差別只在欄位名（EQUIP_SLOTS），
// 所以只留一份實作。-10 累加到 bonus 欄位而不是 base，跟維修工具走同一套帳：
// base 永遠是 config 原始上限，走升級配方換裝備時 bonus 不重設（磨損與補強都跟著走），
// 重新打造一把則歸零。
// base+bonus < 20 時拒用（避免降到 10 以下，讓玩家知道是最終次數）。
const WHETSTONE_MAX_DELTA = -10;
const WHETSTONE_MIN_BASE = 20;

async function useInferiorWhetstoneOn(
  client: Client,
  { userId, guildId, target }: { userId: string; guildId: string; target: EquipSlot }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }
  const spec = EQUIP_SLOTS[target];
  if (!spec) return { ok: false as const, reason: "no_target" as const };

  const profile = await getOrCreate(client, userId, guildId);
  if ((profile.whetstone_inferior_count || 0) <= 0) return { ok: false as const, reason: "no_whetstone" as const };
  if (!slotEquipped(profile, target)) return { ok: false as const, reason: spec.reason };

  // slotEquipped 已確認裝備存在，baseWithBonus 不會回 null
  const curBaseWithBonus = baseWithBonus(profile, target) as number;
  if (curBaseWithBonus < WHETSTONE_MIN_BASE) {
    return { ok: false as const, reason: "max_too_low" as const, maxDurability: curBaseWithBonus, target };
  }

  const pct = await buildingService.getEquipmentMaxDurabilityPct(client, userId, guildId);
  const newBonus = bonusOf(profile, target) + WHETSTONE_MAX_DELTA;
  const effMaxAfter =
    buildingService.effectiveMaxDurability(profile[spec.maxField], pct) + newBonus;

  const res = await client.miningProfilesCollection.updateOne(
    {
      userId,
      guildId,
      whetstone_inferior_count: { $gte: 1 },
      [spec.idField]: profile[spec.idField],
    },
    {
      $set: {
        [spec.maxField]: profile[spec.maxField],
        [spec.bonusField]: newBonus,
        [spec.duraField]: effMaxAfter,
        updatedAt: new Date(),
      },
      $inc: { whetstone_inferior_count: -1 },
    },
  );
  if (res.modifiedCount === 0) return { ok: false as const, reason: "retry" as const };

  return {
    ok: true as const,
    target,
    durabilityAfter: effMaxAfter,
    maxAfter: effMaxAfter,
    bonusAfter: newBonus,
    inferiorLeft: (profile.whetstone_inferior_count || 0) - 1,
    ...(target === "weapon" ? { weaponKey: profile.weapon } : {}),
    ...(target === "shield" ? { shieldKey: profile.shield } : {}),
  };
}

export const useInferiorWhetstone = (client: Client, opts: { userId: string; guildId: string }) =>
  useInferiorWhetstoneOn(client, { ...opts, target: "pickaxe" });
export const useInferiorWhetstoneOnWeapon = (
  client: Client,
  opts: { userId: string; guildId: string }
) =>
  useInferiorWhetstoneOn(client, { ...opts, target: "weapon" });
export const useInferiorWhetstoneOnShield = (
  client: Client,
  opts: { userId: string; guildId: string }
) =>
  useInferiorWhetstoneOn(client, { ...opts, target: "shield" });

// 使用維修工具修復鎬子：依工具階級補 % 耐久、調整 max。
// 例：鋼製 +75% 當前 max、max -3；傳說 +100% 且 max +2。
// max 不能低於 10（避免變垃圾），低於 20 時不允許使用會降 max 的工具。
// 維修工具可作用的四種裝備 = 有耐久的四個欄位，欄位定義與有效上限換算共用 equipDurability。
export const REPAIR_TOOL_TARGETS = EQUIP_SLOTS;
export const repairToolTargetEquipped = slotEquipped;

export async function useRepairTool(
  client: Client,
  {
    userId,
    guildId,
    tier,
    target = "pickaxe",
  }: { userId: string; guildId: string; tier: string; target?: EquipSlot }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }
  const def = (craft?.repairTools as Record<string, RepairToolDef | undefined>)?.[tier];
  if (!def) return { ok: false as const, reason: "no_tool_def" as const };
  const spec = REPAIR_TOOL_TARGETS[target];
  if (!spec) return { ok: false as const, reason: "no_target" as const };

  const profile = await getOrCreate(client, userId, guildId);
  const owned = ((profile.repair_tools || {}) as Record<string, number>)[tier] || 0;
  if (owned <= 0) return { ok: false as const, reason: "no_tool" as const, tier };
  if (!repairToolTargetEquipped(profile, target)) {
    return { ok: false as const, reason: spec.reason, target };
  }

  // maxDelta 一律累加到 bonus 欄位，不動 maxField（maxField 永遠是該裝備 config 的原始上限）。
  // 這樣升級配方覆蓋 maxField 時，維修工具累積的 ±值不會被沖掉，能一路帶到下一階裝備
  // （重新打造出來的是全新裝備，由 craftService 歸零）。
  // 補耐久時要補到「有效上限」，否則裝了鐵匠鋪加成反而補不滿；「不得低於 10」的門檻看 base+bonus。
  const maxDelta = def.maxDelta || 0;
  const pct = await buildingService.getEquipmentMaxDurabilityPct(client, userId, guildId);
  const curBonus = bonusOf(profile, target);
  const curBaseWithBonus = baseWithBonus(profile, target);
  if (maxDelta < 0 && (curBaseWithBonus ?? 0) + maxDelta < MIN_BASE_WITH_BONUS) {
    return {
      ok: false as const, reason: "max_too_low" as const, target,
      maxDurability: effectiveMaxOf(profile, target, pct),
      after: (effectiveMaxOf(profile, target, pct) ?? 0) + maxDelta,
    };
  }

  const newBonus = curBonus + maxDelta;
  const fillMax = buildingService.effectiveMaxDurability(profile[spec.maxField], pct) + newBonus;
  const newDura = Math.min(fillMax, Math.ceil(fillMax * (def.duraPct ?? 1)));

  const res = await client.miningProfilesCollection.updateOne(
    {
      userId,
      guildId,
      [spec.idField]: profile[spec.idField],
      [`repair_tools.${tier}`]: { $gte: 1 },
    },
    {
      $set: {
        [spec.maxField]: profile[spec.maxField],
        [spec.bonusField]: newBonus,
        [spec.duraField]: newDura,
        updatedAt: new Date(),
      },
      $inc: { [`repair_tools.${tier}`]: -1 },
    },
  );
  if (res.modifiedCount === 0) return { ok: false as const, reason: "retry" as const };

  return {
    ok: true as const,
    tier,
    target,
    targetLabel: spec.label,
    targetEmoji: spec.emoji,
    durabilityAfter: newDura,
    maxAfter: fillMax,
    baseMaxAfter: (profile[spec.maxField] ?? 0) + newBonus,
    bonusAfter: newBonus,
    toolsLeft: owned - 1,
    def,
  };
}

// 使用礦石材料原地修復鎬子：補滿耐久至 pickaxe_max_durability，無懲罰。
// 成本為合成配方礦石各取一半（ceil）加石頭×20、煤炭×10。
export async function repairPickaxeWithMaterials(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const profile = await getOrCreate(client, userId, guildId);

  if (!profile.pickaxe || profile.pickaxe === "wood") {
    return { ok: false as const, reason: "no_pickaxe" as const };
  }
  if (typeof profile.pickaxe_max_durability !== "number") {
    return { ok: false as const, reason: "no_pickaxe" as const };
  }
  const guildBuffs = await buildingService
    .getMemberBuildingBuffs(client, userId, guildId)
    .catch((): BuildingBuffs => ({}));
  const effMax = effectiveMaxOf(profile, "pickaxe", guildBuffs.equipment_max_durability_pct || 0) as number;
  if (
    typeof profile.pickaxe_durability === "number" &&
    profile.pickaxe_durability >= effMax
  ) {
    return { ok: false as const, reason: "already_full" as const, durability: profile.pickaxe_durability };
  }

  const baseCost = getPickaxeRepairCost(profile);
  if (!baseCost) return { ok: false as const, reason: "no_recipe" as const };
  const cost = applyRepairDiscount(
    baseCost,
    guildBuffs.equipment_repair_discount_pct || 0
  )!;

  // 檢查背包足量
  const bp = profile.backpack || {};
  const missing: { mat: string; need: number; have: number; isFish?: boolean }[] = [];
  for (const [mat, need] of Object.entries(cost)) {
    const have = bp[mat] || 0;
    if (have < need) missing.push({ mat, need, have });
  }
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, cost };
  }

  // 原子更新：扣材料 + 補滿耐久
  const inc: Record<string, number> = {};
  for (const [mat, need] of Object.entries(cost)) {
    inc[`backpack.${mat}`] = -need;
  }

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: inc,
      $set: {
        pickaxe_durability: effMax,
        updatedAt: new Date(),
      },
    }
  );

  return {
    ok: true as const,
    cost,
    durabilityAfter: effMax,
    maxDurability: effMax,
  };
}

// 武器材料修復：補滿耐久至 weapon_max_durability，無懲罰。
export async function repairWeaponWithMaterials(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const profile = await getOrCreate(client, userId, guildId);

  if (!profile.weapon || profile.weapon === "fist") {
    return { ok: false as const, reason: "no_weapon" as const };
  }
  if (typeof profile.weapon_max_durability !== "number") {
    return { ok: false as const, reason: "no_weapon" as const };
  }
  const guildBuffs = await buildingService
    .getMemberBuildingBuffs(client, userId, guildId)
    .catch((): BuildingBuffs => ({}));
  const effMax = effectiveMaxOf(profile, "weapon", guildBuffs.equipment_max_durability_pct || 0) as number;
  if (
    typeof profile.weapon_durability === "number" &&
    profile.weapon_durability >= effMax
  ) {
    return { ok: false as const, reason: "already_full" as const, durability: profile.weapon_durability };
  }

  const baseCost = getWeaponRepairCost(profile);
  if (!baseCost) return { ok: false as const, reason: "no_recipe" as const };
  const cost = applyRepairDiscount(
    baseCost,
    guildBuffs.equipment_repair_discount_pct || 0
  )!;

  const bp = profile.backpack || {};
  const missing: { mat: string; need: number; have: number; isFish?: boolean }[] = [];
  for (const [mat, need] of Object.entries(cost)) {
    const have = bp[mat] || 0;
    if (have < need) missing.push({ mat, need, have });
  }
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, cost };
  }

  const inc: Record<string, number> = {};
  for (const [mat, need] of Object.entries(cost)) {
    inc[`backpack.${mat}`] = -need;
  }

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: inc,
      $set: {
        weapon_durability: effMax,
        updatedAt: new Date(),
      },
    }
  );

  return {
    ok: true as const,
    cost,
    durabilityAfter: effMax,
    maxDurability: effMax,
  };
}

// 玩家手上最划算的那張維修工具能不能修這件裝備：低階工具會扣上限，扣到 10 以下就不給用。
// 回傳 { tier, name, emoji, count, maxDelta, duraPct, blocked, maxAfter } 或 null。
function repairToolOptionFor(profile: MiningProfile, target: EquipSlot) {
  const tool = bestRepairTool(profile.repair_tools);
  if (!tool) return null;
  const base = baseWithBonus(profile, target);
  if (typeof base !== "number") return null;
  const after = base + tool.maxDelta;
  return { ...tool, blocked: tool.maxDelta < 0 && after < MIN_BASE_WITH_BONUS, maxAfter: after };
}

// 釣竿修復的「選項預覽」（唯讀，不扣材料 / 不扣工具）：供連續釣魚的修理介面顯示成本與可用工具。
// 回傳 { ok, cost, items:[{mat,need,have,isFish}], affordable, tool } 或 { ok:false, reason, tool }。
export async function getRodRepairPreview(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }
  const profile = await getOrCreate(client, userId, guildId);
  if (!profile.fishing_rod || profile.fishing_rod === "bamboo") {
    return { ok: false as const, reason: "no_rod" as const };
  }
  const tool = repairToolOptionFor(profile, "rod");
  const baseCost = getRodRepairCost(profile);
  if (!baseCost) return { ok: false as const, reason: "no_recipe" as const, tool };
  const guildBuffs = await buildingService
    .getMemberBuildingBuffs(client, userId, guildId)
    .catch((): BuildingBuffs => ({}));
  const cost = applyRepairDiscount(baseCost, guildBuffs.equipment_repair_discount_pct || 0)!;

  const bp = (profile.backpack || {}) as Record<string, number>;
  const fb = (profile.fish_bag || {}) as Record<string, number>;
  const isFish = (mat: string) => !!fishDefs[mat];
  const items: { mat: string; need: number; have: number; isFish: boolean }[] = [];
  let affordable = true;
  for (const [mat, need] of Object.entries(cost)) {
    const have = isFish(mat) ? fb[mat] || 0 : bp[mat] || 0;
    if (have < need) affordable = false;
    items.push({ mat, need, have, isFish: isFish(mat) });
  }
  return { ok: true as const, cost, items, affordable, tool };
}

// 釣竿材料修復：補滿耐久至 rod_max_durability，無懲罰。
// 配方含魚類材料時從 fish_bag 扣（如黃金竿吃 shark），礦石類從 backpack 扣。
export async function repairRodWithMaterials(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const profile = await getOrCreate(client, userId, guildId);

  if (!profile.fishing_rod || profile.fishing_rod === "bamboo") {
    return { ok: false as const, reason: "no_rod" as const };
  }
  if (typeof profile.rod_max_durability !== "number") {
    return { ok: false as const, reason: "no_rod" as const };
  }
  const guildBuffs = await buildingService
    .getMemberBuildingBuffs(client, userId, guildId)
    .catch((): BuildingBuffs => ({}));
  const effMax = effectiveMaxOf(profile, "rod", guildBuffs.equipment_max_durability_pct || 0) as number;
  if (
    typeof profile.rod_durability === "number" &&
    profile.rod_durability >= effMax
  ) {
    return { ok: false as const, reason: "already_full" as const, durability: profile.rod_durability };
  }

  const baseCost = getRodRepairCost(profile);
  if (!baseCost) return { ok: false as const, reason: "no_recipe" as const };
  const cost = applyRepairDiscount(
    baseCost,
    guildBuffs.equipment_repair_discount_pct || 0
  )!;

  const bp = (profile.backpack || {}) as Record<string, number>;
  const fb = (profile.fish_bag || {}) as Record<string, number>;
  const isFish = (mat: string) => !!fishDefs[mat];

  const missing: { mat: string; need: number; have: number; isFish?: boolean }[] = [];
  for (const [mat, need] of Object.entries(cost)) {
    const have = isFish(mat) ? (fb[mat] || 0) : (bp[mat] || 0);
    if (have < need) missing.push({ mat, need, have });
  }
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, cost };
  }

  const inc: Record<string, number> = {};
  for (const [mat, need] of Object.entries(cost)) {
    if (isFish(mat)) {
      inc[`fish_bag.${mat}`] = -need;
    } else {
      inc[`backpack.${mat}`] = -need;
    }
  }

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: inc,
      $set: {
        rod_durability: effMax,
        updatedAt: new Date(),
      },
    }
  );

  return {
    ok: true as const,
    cost,
    durabilityAfter: effMax,
    maxDurability: effMax,
  };
}

export async function getShieldRepairPreview(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }
  const profile = await getOrCreate(client, userId, guildId);
  if (!profile.shield) return { ok: false as const, reason: "no_shield" as const };
  const baseCost = getShieldRepairCost(profile);
  if (!baseCost) return { ok: false as const, reason: "no_recipe" as const };
  const guildBuffs = await buildingService
    .getMemberBuildingBuffs(client, userId, guildId)
    .catch((): BuildingBuffs => ({}));
  const cost = applyRepairDiscount(baseCost, guildBuffs.equipment_repair_discount_pct || 0)!;

  const bp = profile.backpack || {};
  const items: { mat: string; need: number; have: number; isFish: boolean }[] = [];
  let affordable = true;
  for (const [mat, need] of Object.entries(cost)) {
    const have = bp[mat] || 0;
    if (have < need) affordable = false;
    items.push({ mat, need, have, isFish: false });
  }
  return { ok: true as const, cost, items, affordable };
}

// 盾牌材料修復：補滿耐久至 shield_max_durability，無懲罰。
// 盾原本只有劣質磨石一條路（補滿但 max -10），是四種裝備裡唯一沒有材料修復的。
export async function repairShieldWithMaterials(
  client: Client,
  { userId, guildId }: { userId: string; guildId: string }
) {
  if (!mining?.enabled || !client.miningProfilesCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const profile = await getOrCreate(client, userId, guildId);

  if (!profile.shield) return { ok: false as const, reason: "no_shield" as const };
  if (typeof profile.shield_max_durability !== "number") {
    return { ok: false as const, reason: "no_shield" as const };
  }
  const guildBuffs = await buildingService
    .getMemberBuildingBuffs(client, userId, guildId)
    .catch((): BuildingBuffs => ({}));
  const effMax = effectiveMaxOf(profile, "shield", guildBuffs.equipment_max_durability_pct || 0) as number;
  if (
    typeof profile.shield_durability === "number" &&
    profile.shield_durability >= effMax
  ) {
    return { ok: false as const, reason: "already_full" as const, durability: profile.shield_durability };
  }

  const baseCost = getShieldRepairCost(profile);
  if (!baseCost) return { ok: false as const, reason: "no_recipe" as const };
  const cost = applyRepairDiscount(
    baseCost,
    guildBuffs.equipment_repair_discount_pct || 0
  )!;

  const bp = profile.backpack || {};
  const missing: { mat: string; need: number; have: number; isFish?: boolean }[] = [];
  for (const [mat, need] of Object.entries(cost)) {
    if ((bp[mat] || 0) < need) missing.push({ mat, need, have: bp[mat] || 0 });
  }
  if (missing.length > 0) {
    return { ok: false as const, reason: "insufficient" as const, missing, cost };
  }

  const inc: Record<string, number> = {};
  for (const [mat, need] of Object.entries(cost)) inc[`backpack.${mat}`] = -need;

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: inc,
      $set: {
        shield_durability: effMax,
        updatedAt: new Date(),
      },
    }
  );

  return {
    ok: true as const,
    cost,
    durabilityAfter: effMax,
    maxDurability: effMax,
  };
}

// miningProfile 定義、對外沿用舊的 module.exports 形狀
export { isBatchPassActive };
