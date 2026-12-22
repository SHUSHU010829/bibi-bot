import "colors";
import type { Client } from "discord.js";
import type { UpdateFilter, Filter } from "mongodb";
import { mining } from "../../config";
import { getOrCreate, backpackCapacity, backpackUsed } from "./miningProfile";
import { weightedRandom } from "./weightedRandom";
import { priceOf } from "./overflowConfirm";
import * as serverFlags from "../serverFlags";
import grantCoins = require("../economy/grantCoins");
import type { MiningProfileDoc } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";

export type AppraisalQuality = "normal" | "low" | "high";

/** config 的賭石產出表一列。requiresFlag 未開時權重視為 0。 */
interface AppraisalOutcome {
  ore?: string;
  weight?: number;
  minQty?: number;
  maxQty?: number;
  requiresFlag?: string;
}

interface StoneAppraisalConfig {
  enabled?: boolean;
  feePerStone?: number;
  windowMs?: number;
  outcomes?: AppraisalOutcome[];
  outcomesLow?: AppraisalOutcome[];
  outcomesHigh?: AppraisalOutcome[];
}

function cfg(): StoneAppraisalConfig {
  return mining.stoneAppraisal || {};
}

export interface RollOutcomesResult {
  /** ore -> qty */
  winnings: Record<string, number>;
  /** 每顆：{ ore, qty } 或 null（碎掉） */
  rolls: ({ ore: string; qty: number } | null)[];
}

// 逐顆開石頭（純函式，不碰 DB）。回傳贏得礦石總表與每顆結果（供呈現）。
// 三張表：normal = 一般挖到的石頭；low = 碎石合成的劣質賭石；high = 優質賭石。
// low 原本沒有自己的表而落到 normal，導致「劣質賭石限定」的產物會從一般石頭開出來。
// flags：全服解鎖旗標集合。帶 requiresFlag 的產物在旗標未開之前權重視為 0
// （魔晶礦要等主線活動達標才會從賭石開出，不能在活動前就外流）。
export function rollOutcomes(
  count: number,
  quality: AppraisalQuality = "normal",
  flags: Record<string, unknown> = {},
): RollOutcomesResult {
  const c = cfg();
  const table =
    quality === "high" && Array.isArray(c.outcomesHigh)
      ? c.outcomesHigh
      : quality === "low" && Array.isArray(c.outcomesLow)
        ? c.outcomesLow
        : c.outcomes;
  const outcomes = Array.isArray(table) ? table : [];
  const weights: Record<string, number> = {};
  outcomes.forEach((o, i) => {
    const locked = o.requiresFlag && !flags[o.requiresFlag];
    weights[String(i)] = locked ? 0 : o.weight || 0;
  });

  const winnings: Record<string, number> = {};
  const rolls: RollOutcomesResult["rolls"] = [];
  for (let i = 0; i < count; i++) {
    const idx = weightedRandom(weights);
    const o = idx != null ? outcomes[Number(idx)] : null;
    if (!o || !o.ore) {
      rolls.push(null);
      continue;
    }
    const min = o.minQty ?? 1;
    const max = o.maxQty ?? min;
    const q = Math.floor(Math.random() * (max - min + 1)) + min;
    winnings[o.ore] = (winnings[o.ore] || 0) + q;
    rolls.push({ ore: o.ore, qty: q });
  }
  return { winnings, rolls };
}

export interface AppraiseArgs {
  userId: string;
  guildId: string;
  member?: MemberLike;
  username?: string;
  ts?: number;
  allowOverflow?: boolean;
  requestedCount?: number | null;
}

export type AppraiseResult =
  | {
      ok: true;
      count: number;
      fee: number;
      winnings: Record<string, number>;
      acceptedWinnings: Record<string, number>;
      foldedWinnings: Record<string, number>;
      overflowCoins: number;
      rolls: RollOutcomesResult["rolls"];
      gainedDiamond: boolean;
      balanceAfter: number;
      synthetic: boolean;
      quality: AppraisalQuality;
    }
  | {
      ok: false;
      reason: "disabled" | "no_pending" | "stale" | "expired" | "no_stone" | "charge_failed";
    }
  | { ok: false; reason: "no_coins"; fee: number; balance: number }
  | { ok: false; reason: "backpack_full"; used: number; cap: number };

// 賭石：把「剛挖到那一次」的石頭付費逐顆開出，有機率變成別種礦。
// ts 為按鈕帶上的挖礦時間戳，必須與 DB 中 pending_appraisal.ts 相符（單次性 + 只認最新一次挖礦）。
// allowOverflow=true：開出的礦背包放不下時，依系統收購價依序折最低價礦為金幣（保留高價礦）。
export async function appraise(
  client: Client,
  { userId, guildId, member, username, ts, allowOverflow = false, requestedCount = null }: AppraiseArgs,
): Promise<AppraiseResult> {
  const c = cfg();
  if (!mining.enabled || !c.enabled) return { ok: false as const, reason: "disabled" as const };
  if (!client.miningProfilesCollection || !client.userCoinsCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const profile = await getOrCreate(client, userId, guildId);
  const pending = profile.pending_appraisal;

  // 只有剛挖到石頭那次（pending 存在、ts 對得上、未逾時）才能賭
  if (!pending || typeof pending.ts !== "number") {
    return { ok: false as const, reason: "no_pending" as const };
  }
  if (typeof ts === "number" && pending.ts !== ts) {
    return { ok: false as const, reason: "stale" as const };
  }
  const windowMs = c.windowMs || 0;
  if (windowMs > 0 && Date.now() - pending.ts > windowMs) {
    return { ok: false as const, reason: "expired" as const };
  }

  const pendingQty = Math.max(0, Math.floor(pending.qty || 0));
  const synthetic = pending.synthetic === true;
  const haveStone = profile.backpack?.stone || 0;
  // 挖到後若被事件扣掉，照實際剩下的石頭數量賭（有幾顆賭幾顆）；synthetic（碎石合成觸發）不依賴背包石頭。
  let count = synthetic ? pendingQty : Math.min(pendingQty, haveStone);
  // 批次賭石：玩家指定要賭幾顆（夾在可賭上限內）
  if (requestedCount != null) {
    count = Math.min(count, Math.max(0, Math.floor(requestedCount)));
  }
  if (count <= 0) return { ok: false as const, reason: "no_stone" as const };
  const quality: AppraisalQuality =
    pending.quality === "high" || pending.quality === "low" ? pending.quality : "normal";

  const feePerStone = Math.max(0, Math.floor(c.feePerStone || 0));
  const fee = feePerStone * count;

  const balanceDoc = await client.userCoinsCollection
    .findOne({ userId, guildId }, { projection: { totalCoins: 1 } })
    .catch(() => null);
  const totalCoins = balanceDoc?.totalCoins || 0;
  if (totalCoins < fee) {
    return { ok: false as const, reason: "no_coins" as const, fee, balance: totalCoins };
  }

  // 先 roll，再算背包淨變化（石頭被消耗、贏得礦石加回）
  const flags = await serverFlags.allSet(client, guildId);
  const { winnings, rolls } = rollOutcomes(count, quality, flags);
  const gained = Object.values(winnings).reduce((s, n) => s + n, 0);
  const cap = backpackCapacity(profile, mining);
  const used = backpackUsed(profile);
  // synthetic 賭石不會佔/扣背包的石頭格子，所以剩餘容量就是 cap - used
  const freeAfterConsume = synthetic ? cap - used : cap - (used - count);

  // 算出哪些 winnings 進背包、哪些折金幣
  const acceptedWinnings: Record<string, number> = { ...winnings };
  const foldedWinnings: Record<string, number> = {};
  let overflowCoins = 0;
  if (gained > freeAfterConsume) {
    if (!allowOverflow) {
      return { ok: false as const, reason: "backpack_full" as const, used, cap };
    }
    let needToFold = gained - freeAfterConsume;
    const sortedOres = Object.keys(acceptedWinnings).sort(
      (a, b) => priceOf(a) - priceOf(b)
    );
    for (const ore of sortedOres) {
      if (needToFold <= 0) break;
      const have = acceptedWinnings[ore] || 0;
      const fold = Math.min(have, needToFold);
      if (fold > 0) {
        acceptedWinnings[ore] = have - fold;
        foldedWinnings[ore] = (foldedWinnings[ore] || 0) + fold;
        overflowCoins += priceOf(ore) * fold;
        needToFold -= fold;
      }
    }
  }

  // 原子更新：條件鎖 pending_appraisal.ts（保證單次）與石頭庫存，扣石頭 + 加礦 + 清 pending
  // synthetic 不扣 backpack.stone（沒有實體石頭來源）
  const inc: Record<string, number> = {};
  if (!synthetic) inc["backpack.stone"] = -count;
  for (const [ore, q] of Object.entries(acceptedWinnings)) {
    if (q > 0) inc[`backpack.${ore}`] = (inc[`backpack.${ore}`] || 0) + q;
  }
  // 全部開出的礦石都計入 lifetime_ore（含折金幣的部分），讓排行榜 / 個人累計反映賭石所得
  for (const [ore, q] of Object.entries(winnings)) {
    if (q > 0) inc[`lifetime_ore.${ore}`] = (inc[`lifetime_ore.${ore}`] || 0) + q;
  }
  const filter: Filter<MiningProfileDoc> = {
    userId,
    guildId,
    "pending_appraisal.ts": pending.ts,
  };
  if (!synthetic) filter["backpack.stone"] = { $gte: count };
  const update: UpdateFilter<MiningProfileDoc> = {
    $set: { pending_appraisal: null, updatedAt: new Date() },
  };
  if (Object.keys(inc).length > 0) update.$inc = inc;
  const res = await client.miningProfilesCollection.updateOne(filter, update);
  // 沒改到：pending 已被用掉（重複點）或石頭已不足
  if (res.modifiedCount === 0) return { ok: false as const, reason: "stale" as const };

  // 扣鑑定費（sink）。失敗則回滾礦石異動，避免免費賭石
  const grant = await grantCoins(client, {
    userId,
    guildId,
    username,
    amount: -fee,
    source: "stone_appraisal",
    member,
    meta: { count, winnings },
  });
  if (!grant) {
    const rollback: Record<string, number> = {};
    if (!synthetic) rollback["backpack.stone"] = count;
    for (const [ore, q] of Object.entries(acceptedWinnings)) {
      if (q > 0) rollback[`backpack.${ore}`] = -q;
    }
    for (const [ore, q] of Object.entries(winnings)) {
      if (q > 0) rollback[`lifetime_ore.${ore}`] = -q;
    }
    if (Object.keys(rollback).length > 0) {
      await client.miningProfilesCollection
        .updateOne(
          { userId, guildId },
          { $inc: rollback, $set: { updatedAt: new Date() } },
        )
        .catch(() => {});
    }
    return { ok: false as const, reason: "charge_failed" as const };
  }

  // 折金幣入帳（不影響 fee 扣款）
  let balanceAfter = grant.doc?.totalCoins ?? totalCoins - fee;
  if (overflowCoins > 0) {
    const ofGrant = await grantCoins(client, {
      userId, guildId, username,
      amount: overflowCoins,
      source: "stone_appraisal_overflow",
      member,
      meta: { count, foldedWinnings },
    }).catch(() => null);
    if (ofGrant?.doc?.totalCoins != null) balanceAfter = ofGrant.doc.totalCoins;
  }

  return {
    ok: true as const,
    count,
    fee,
    winnings,
    acceptedWinnings,
    foldedWinnings,
    overflowCoins,
    rolls,
    gainedDiamond: (winnings.diamond || 0) > 0,
    balanceAfter,
    synthetic,
    quality,
  };
}
