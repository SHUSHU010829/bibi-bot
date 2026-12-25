// 委託版的服務委託：代修與便當。收物品的委託沿用市集收購單。
// 逼幣只在玩家之間移動，手續費回收；不會憑空增加。
import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { ObjectId } from "mongodb";
import { dungeon, fishing, mining, town } from "../../../config";
import type { CommissionDoc, CommissionKind, FoodBagItem, GearKey, MiningProfile } from "../../../types/db";
import type { MemberLike } from "../../../utils/memberRoles";
import { getOrCreate } from "../../mining/miningProfile";
import { EQUIP_SLOTS, effectiveMaxOf, equipMaxPct, type EquipSlot } from "../../mining/equipDurability";
import {
  applyRepairDiscount,
  getPickaxeRepairCost,
  getRodRepairCost,
  getShieldRepairCost,
  getWeaponRepairCost,
} from "../../mining/mineService";
import { SPECIAL_MAT_FIELDS, isFishMaterial, ownedMaterial } from "../../mining/craftMaterials";
import { listFresh, removeFood } from "../../fishing/foodBag";
import * as buildingService from "../../guildClub/buildingService";
import * as apService from "../apService";
import { fireImmediateCheck } from "../../economy/suspiciousTransferDetector";
import { dailyCapFor, dailyUsage } from "../../economy/transferService";
import grantCoins = require("../../economy/grantCoins");
import { quotaKey, withUserLock } from "../../../utils/userLock";
import logger = require("../../../utils/logger");
import * as jobService from "../jobs/jobService";
import { hasTalent, perks, repairBonusOf, type JobState } from "../jobs/jobRules";
import { gearLabel } from "../jobs/gearLabels";

export const cfg = () => town.commission;

export interface CommissionActor {
  userId: string;
  guildId: string;
  member?: MemberLike;
  username?: string;
}

export interface Problem {
  title: string;
  detail: string;
  hint: string;
}

type Result<T> = ({ ok: true } & T) | { ok: false; problem: Problem };

const fail = (title: string, detail: string, hint: string) => ({ ok: false as const, problem: { title, detail, hint } });

const REPAIR_COSTS: Record<EquipSlot, (profile: MiningProfile) => Record<string, number> | null> = {
  pickaxe: getPickaxeRepairCost,
  weapon: getWeaponRepairCost,
  shield: getShieldRepairCost,
  rod: getRodRepairCost,
};

export const feeOf = (reward: number, poster?: JobState) =>
  poster?.job === "merchant" ? 0 : Math.floor(reward * cfg().feeRate);

/** 委託版上可以訂的遠征道具 */
export const GEAR_ORDERS: GearKey[] = ["bento", "fine", "kit"];
const isGearKind = (kind: CommissionKind) => kind === "bento" || kind === "kit";

export function equipLabel(slot: string, itemId: string | null): string {
  const spec = EQUIP_SLOTS[slot as EquipSlot];
  if (!spec) return "🔧 裝備";
  const tables: Record<EquipSlot, unknown> = {
    pickaxe: mining.pickaxes,
    weapon: dungeon.weapons,
    shield: dungeon.shields,
    rod: fishing.rods,
  };
  const def = (tables[slot as EquipSlot] as Record<string, { name?: string; emoji?: string } | undefined>)[itemId || ""];
  return def?.name ? `${def.emoji || spec.emoji} ${def.name}` : `${spec.emoji} ${spec.label}`;
}

export function mealLabel(recipeId: string): string {
  const def = (fishing.recipes as unknown as Record<string, { name?: string; emoji?: string } | undefined>)[recipeId];
  return `${def?.emoji || "🍱"} ${def?.name || "便當"}`;
}

export const recipeChoices = () =>
  Object.keys(fishing.recipes).map((id) => ({ value: id, label: mealLabel(id) }));

export const commissionTitle = (doc: Pick<CommissionDoc, "kind" | "target" | "item_id">) =>
  doc.kind === "repair"
    ? `🔧 代修 ${equipLabel(doc.target, doc.item_id)}`
    : isGearKind(doc.kind)
      ? `訂道具 ${gearLabel(doc.target as GearKey)}`
      : `訂便當 ${mealLabel(doc.target)}`;

async function damage(client: Client, userId: string, guildId: string, slot: EquipSlot) {
  const spec = EQUIP_SLOTS[slot];
  const profile = await getOrCreate(client, userId, guildId);
  const itemId = profile[spec.idField];
  const current = profile[spec.duraField];
  if (!itemId || itemId === spec.none || typeof current !== "number") return null;
  const max = effectiveMaxOf(profile, slot, await equipMaxPct(client, userId, guildId));
  if (typeof max !== "number") return null;
  return { profile, itemId: String(itemId), current, max };
}

/** 目前可以發代修的裝備（有穿、有磨損、有修理配方） */
export async function repairableSlots(client: Client, actor: CommissionActor) {
  const slots: { slot: EquipSlot; label: string; current: number; max: number }[] = [];
  for (const slot of Object.keys(EQUIP_SLOTS) as EquipSlot[]) {
    const state = await damage(client, actor.userId, actor.guildId, slot);
    if (state && state.current < state.max && REPAIR_COSTS[slot](state.profile)) {
      slots.push({ slot, label: equipLabel(slot, state.itemId), current: state.current, max: state.max });
    }
  }
  return slots;
}

interface PostInput {
  kind: CommissionKind;
  target: string;
  reward: number;
}

export async function post(client: Client, actor: CommissionActor, input: PostInput): Promise<Result<{ doc: CommissionDoc }>> {
  return withUserLock(quotaKey(actor.guildId, actor.userId), () => createPost(client, actor, input));
}

async function createPost(
  client: Client,
  actor: CommissionActor,
  { kind, target, reward }: PostInput,
): Promise<Result<{ doc: CommissionDoc }>> {
  const { userId, guildId, member, username } = actor;
  const { minReward, maxReward, maxOpenPerUser, ttlMs } = cfg();
  if (!Number.isInteger(reward) || reward < minReward || reward > maxReward) {
    return fail(
      "酬金不在範圍內",
      `要填 ${minReward.toLocaleString()} 到 ${maxReward.toLocaleString()} 的整數。`,
      "重新發一張。",
    );
  }

  let itemId: string | null = null;
  if (kind === "repair") {
    const state = target in EQUIP_SLOTS ? await damage(client, userId, guildId, target as EquipSlot) : null;
    if (!state || state.current >= state.max) {
      return fail("這件裝備不用修", "耐久是滿的，或目前沒有裝備。", "用壞了再來發委託。");
    }
    itemId = state.itemId;
  } else if (isGearKind(kind)) {
    if (!GEAR_ORDERS.includes(target as GearKey) || (kind === "kit") !== (target === "kit")) {
      return fail("沒有這個道具", "請從選單重新選。", "重新發一張。");
    }
  } else if (!(target in fishing.recipes)) {
    return fail("沒有這道料理", "請從選單重新選。", "重新發一張。");
  }

  const open = await client.commissionsCollection.countDocuments({ requesterId: userId, guildId, status: "open" });
  if (open >= maxOpenPerUser) {
    return fail("委託太多了", `最多同時 ${maxOpenPerUser} 張，你已經有 ${open} 張。`, "取消一張，或等有人接。");
  }

  if (cfg().countsTowardTransferCap) {
    const cap = (await dailyCapFor(client, userId, guildId, member)) + cfg().extraDailyCap;
    const { used } = await dailyUsage(client, userId, guildId);
    if (used + reward > cap) {
      const remain = Math.max(0, cap - used);
      return fail(
        "超過今日額度",
        `轉帳和委託酬金共用每日額度：今天已用 ${used.toLocaleString()} / ${cap.toLocaleString()}，這張要 ${reward.toLocaleString()}。`,
        remain >= minReward ? `酬金調到 ${remain.toLocaleString()} 以內就能發。` : "額度每日 00:00 重置，明天再發。",
      );
    }
  }

  const fee = feeOf(reward, await jobService.getState(client, userId, guildId));
  const balance = (await client.userCoinsCollection.findOne({ userId, guildId }))?.totalCoins || 0;
  if (balance < reward + fee) {
    return fail(
      "逼幣不夠",
      `需要 ${(reward + fee).toLocaleString()}（酬金 ${reward.toLocaleString()} + 手續費 ${fee.toLocaleString()}），目前 ${balance.toLocaleString()}。`,
      "調低酬金，或先賺一些。",
    );
  }

  const doc: CommissionDoc = {
    commission_id: new ObjectId().toString(),
    guildId,
    requesterId: userId,
    kind,
    target,
    item_id: itemId,
    reward,
    fee,
    status: "open",
    helperId: null,
    created_at: new Date(),
    expires_at: new Date(Date.now() + ttlMs),
    settled_at: null,
  };
  const debit = await grantCoins(client, {
    userId,
    guildId,
    username,
    member,
    amount: -(reward + fee),
    source: "commission_escrow",
    meta: { commissionId: doc.commission_id, reward, fee },
  });
  if (!debit) return fail("扣款失敗", "逼幣沒有被扣走。", "請再試一次。");
  try {
    await client.commissionsCollection.insertOne({ ...doc });
  } catch (error) {
    await refund(client, doc);
    throw error;
  }
  return { ok: true, doc };
}

async function refund(client: Client, doc: CommissionDoc): Promise<void> {
  await grantCoins(client, {
    userId: doc.requesterId,
    guildId: doc.guildId,
    amount: doc.reward + doc.fee,
    source: "commission_refund",
    meta: { commissionId: doc.commission_id },
  }).catch((e) => logger.error(`commission ${doc.commission_id} 退款 ${doc.reward + doc.fee}: ${e}`));
}

/** open → cancelled / expired，只有成功改到狀態的那次退款 */
async function close(client: Client, doc: CommissionDoc, status: "cancelled" | "expired"): Promise<boolean> {
  const res = await client.commissionsCollection.updateOne(
    { commission_id: doc.commission_id, status: doc.status === "settling" ? "settling" : "open" },
    { $set: { status, settled_at: new Date() } },
  );
  if (!res.modifiedCount) return false;
  await refund(client, doc);
  return true;
}

export const getCommission = (client: Client, guildId: string, id: string) =>
  client.commissionsCollection.findOne({ guildId, commission_id: id });

export async function cancel(client: Client, actor: CommissionActor, id: string): Promise<Result<{ doc: CommissionDoc }>> {
  const doc = await getCommission(client, actor.guildId, id);
  if (!doc || doc.requesterId !== actor.userId || doc.status !== "open" || !(await close(client, doc, "cancelled"))) {
    return fail("取消不了", "這張委託已經有人接走或結束了。", "重新整理委託版看看。");
  }
  return { ok: true, doc };
}

export async function listOpen(client: Client, guildId: string, page: number) {
  const filter = { guildId, status: "open" as const, expires_at: { $gt: new Date() } };
  const size = cfg().pageSize;
  const total = await client.commissionsCollection.countDocuments(filter);
  const docs = await client.commissionsCollection
    .find(filter)
    .sort({ created_at: -1 })
    .skip(page * size)
    .limit(size)
    .toArray();
  return { docs, total, pages: Math.max(1, Math.ceil(total / size)) };
}

export async function expireCommissions(client: Client): Promise<number> {
  const stale = await client.commissionsCollection
    .find({ status: "open", expires_at: { $lt: new Date() } })
    .limit(50)
    .toArray();
  let count = 0;
  for (const doc of stale) if (await close(client, doc, "expired")) count += 1;
  return count;
}

const materialPath = (mat: string) =>
  SPECIAL_MAT_FIELDS[mat as keyof typeof SPECIAL_MAT_FIELDS] ?? `${isFishMaterial(mat) ? "fish_bag" : "backpack"}.${mat}`;

/** 接代修單要付的材料，以及接單人手上夠不夠 */
export async function repairQuote(client: Client, helper: CommissionActor, doc: CommissionDoc) {
  const slot = doc.target as EquipSlot;
  const state = await damage(client, doc.requesterId, doc.guildId, slot);
  if (!state || state.itemId !== doc.item_id || state.current >= state.max) return null;
  const base = REPAIR_COSTS[slot](state.profile);
  if (!base) return null;
  const buffs = await buildingService.getMemberBuildingBuffs(client, helper.userId, helper.guildId).catch(() => null);
  // 出力的是接單人，折扣跟著接單人的公會走
  const cost = applyRepairDiscount(base, buffs?.equipment_repair_discount_pct || 0)!;
  const profile = await getOrCreate(client, helper.userId, helper.guildId);
  const job = await jobService.getState(client, helper.userId, helper.guildId);
  const thrifty = hasTalent(job, "thrifty_repair") ? 1 - perks().thriftyRepairDiscount : 1;
  const materials = Object.entries(cost).map(([mat, base]) => {
    const need = Math.max(1, Math.ceil(base * thrifty));
    return { mat, need, have: ownedMaterial(profile, mat) };
  });
  // 修完會超過上限的部分跟著接單人的職業走
  const after = state.max + Math.floor(state.max * repairBonusOf(job));
  return { materials, max: state.max, after, current: state.current };
}

/** 接單人手上符合新鮮度的同款料理，最新鮮的那份 */
export async function mealFor(client: Client, helper: CommissionActor, recipeId: string) {
  const profile = await getOrCreate(client, helper.userId, helper.guildId);
  return (
    listFresh(profile)
      .filter((f) => f.recipeId === recipeId && f.freshness >= cfg().minMealFreshness)
      .sort((a, b) => b.freshness - a.freshness)[0] || null
  );
}

/** 同兩個人今天（不分誰發誰接）是否已經完成過別張單；職業經驗一天只算一次 */
async function pairedToday(client: Client, doc: CommissionDoc, helperId: string): Promise<boolean> {
  const since = DateTime.now().setZone(town.timezone).startOf("day").toJSDate();
  const done = await client.commissionsCollection.countDocuments({
    guildId: doc.guildId,
    commission_id: { $ne: doc.commission_id },
    status: "done",
    settled_at: { $gte: since },
    $or: [
      { requesterId: doc.requesterId, helperId },
      { requesterId: helperId, helperId: doc.requesterId },
    ],
  });
  return done > 0;
}

/** settling 超過這麼久就當作中斷了 */
const STUCK_MS = 10 * 60 * 1000;

const track = (client: Client, doc: CommissionDoc, set: Partial<CommissionDoc>) =>
  client.commissionsCollection.updateOne({ commission_id: doc.commission_id, status: "settling" }, { $set: set });

async function doRepair(client: Client, helper: CommissionActor, doc: CommissionDoc): Promise<Problem | "stale" | null> {
  const quote = await repairQuote(client, helper, doc);
  if (!quote) return "stale";
  const filter: Record<string, unknown> = { userId: helper.userId, guildId: helper.guildId };
  const inc: Record<string, number> = {};
  for (const { mat, need } of quote.materials) {
    filter[materialPath(mat)] = { $gte: need };
    inc[materialPath(mat)] = -need;
  }
  const debit = await client.miningProfilesCollection.updateOne(filter, { $inc: inc, $set: { updatedAt: new Date() } });
  if (!debit.modifiedCount) return { title: "材料不足", detail: "背包裡的材料不夠修這件裝備。", hint: "補齊材料再接單。" };
  await track(client, doc, { taken: { materials: quote.materials.map((m) => ({ path: materialPath(m.mat), qty: m.need })) } });

  const spec = EQUIP_SLOTS[doc.target as EquipSlot];
  const job = await jobService.getState(client, helper.userId, helper.guildId);
  const fixed = await client.miningProfilesCollection.updateOne(
    { userId: doc.requesterId, guildId: doc.guildId, [spec.idField]: doc.item_id },
    // 找人修的好處：附送一點超過上限的耐久，自己修拿不到
    { $set: { [spec.duraField]: quote.after, updatedAt: new Date() } },
  );
  if (!fixed.matchedCount) {
    const giveBack = Object.fromEntries(Object.entries(inc).map(([k, v]) => [k, -v]));
    await client.miningProfilesCollection.updateOne(
      { userId: helper.userId, guildId: helper.guildId },
      { $inc: giveBack },
    );
    await client.commissionsCollection.updateOne({ commission_id: doc.commission_id }, { $unset: { taken: "" } });
    return "stale";
  }
  if (hasTalent(job, "sharpen")) {
    await addSharpen(client, doc.requesterId, doc.guildId);
  }
  return null;
}

async function addSharpen(client: Client, userId: string, guildId: string) {
  await apService.getOrCreateTownProfile(client, userId, guildId);
  // 重新補滿，不累加
  await client.townProfilesCollection.updateOne({ userId, guildId }, { $set: { sharpen_trips: perks().sharpenTrips } });
}

async function doGear(client: Client, helper: CommissionActor, doc: CommissionDoc): Promise<Problem | null> {
  const key = doc.target as GearKey;
  if (!(await jobService.takeGear(client, helper.userId, helper.guildId, key))) {
    return { title: "手上沒有這個道具", detail: `需要 1 個 ${gearLabel(key)}。`, hint: "便當要廚師做，工具要工匠做，做好再接單。" };
  }
  await track(client, doc, { taken: { gear: key } });
  await jobService.addGear(client, doc.requesterId, doc.guildId, key, 1);
  return null;
}

async function doMeal(client: Client, helper: CommissionActor, doc: CommissionDoc): Promise<Problem | null> {
  const food = await mealFor(client, helper, doc.target);
  if (!food || !(await removeFood(client, helper.userId, helper.guildId, food.id))) {
    return {
      title: "手上沒有這道料理",
      detail: `需要新鮮度 ${Math.round(cfg().minMealFreshness * 100)}% 以上的 ${mealLabel(doc.target)}。`,
      hint: "先用 /料理 做一份再接單。",
    };
  }
  const item: FoodBagItem = { id: food.id, recipeId: food.recipeId, cookedAt: food.cookedAt, useCoal: food.useCoal };
  await track(client, doc, { taken: { food: item } });
  await getOrCreate(client, doc.requesterId, doc.guildId);
  await client.miningProfilesCollection.updateOne(
    { userId: doc.requesterId, guildId: doc.guildId },
    { $push: { food_bag: item }, $set: { updatedAt: new Date() } },
  );
  return null;
}

export async function accept(client: Client, helper: CommissionActor, id: string): Promise<Result<{ doc: CommissionDoc }>> {
  const doc = await getCommission(client, helper.guildId, id);
  const gone = fail("接不到了", "這張委託已經被接走、取消或過期。", "重新整理委託版看看。");
  if (!doc || doc.status !== "open" || doc.expires_at.getTime() < Date.now()) return gone;
  if (doc.requesterId === helper.userId) return fail("不能接自己的委託", "這是你自己發的。", "想收回可以取消。");

  const claimed = await client.commissionsCollection.updateOne(
    { commission_id: id, status: "open" },
    { $set: { status: "settling", helperId: helper.userId, settling_at: new Date() } },
  );
  if (!claimed.modifiedCount) return gone;

  const reopen = () =>
    client.commissionsCollection.updateOne(
      { commission_id: id, status: "settling" },
      { $set: { status: "open", helperId: null }, $unset: { taken: "", settling_at: "" } },
    );
  let problem: Problem | "stale" | null;
  try {
    problem =
      doc.kind === "repair"
        ? await doRepair(client, helper, doc)
        : isGearKind(doc.kind)
          ? await doGear(client, helper, doc)
          : await doMeal(client, helper, doc);
  } catch (error) {
    // 東西已經扣走就留在 settling，交給 recoverStuckCommissions 退還；讀不到也一樣
    const current = await getCommission(client, helper.guildId, id).catch(() => null);
    if (current && !current.taken) await reopen();
    throw error;
  }
  if (problem === "stale") {
    // 裝備換掉了或已經修好，這張單永遠接不了，直接退款
    await close(client, { ...doc, status: "settling" }, "cancelled");
    return fail("這張委託作廢了", "對方的裝備已經換掉或修好了。", "酬金已退給發單人。");
  }
  if (problem) {
    await reopen();
    return { ok: false, problem };
  }

  await track(client, doc, { delivered: true });
  await payHelper(client, { ...doc, helperId: helper.userId }, helper);
  if (!(await pairedToday(client, doc, helper.userId))) {
    const xp = doc.kind === "repair" ? town.jobs.xp.repair : town.jobs.xp.delivery;
    await jobService.addXp(client, helper.userId, helper.guildId, xp);
    await jobService.addXp(client, doc.requesterId, doc.guildId, town.jobs.xp.commissionDone, "merchant");
  }
  fireImmediateCheck(client, { guildId: doc.guildId, senderId: doc.requesterId, recipientId: helper.userId });
  return { ok: true, doc };
}

async function payHelper(client: Client, doc: CommissionDoc, helper?: CommissionActor): Promise<void> {
  const id = doc.commission_id;
  // 先標記再發：中斷後重跑寧可漏發（流水查得到）也不重複發
  const marked = await client.commissionsCollection.updateOne(
    { commission_id: id, status: "settling", paid: { $ne: true } },
    { $set: { paid: true } },
  );
  if (marked.modifiedCount && doc.helperId) {
    await grantCoins(client, {
      userId: doc.helperId,
      guildId: doc.guildId,
      username: helper?.username,
      member: helper?.member,
      amount: doc.reward,
      source: "commission_payout",
      meta: { commissionId: id, requesterId: doc.requesterId, amount: doc.reward },
    }).catch((e) => logger.error(`commission ${id} 付款 ${doc.reward} → ${doc.helperId}: ${e}`));
  }
  await client.commissionsCollection.updateOne(
    { commission_id: id, status: "settling" },
    { $set: { status: "done", settled_at: new Date() } },
  );
}

/** 接單做到一半被中斷：東西已送到就補完付款，否則把接單人的東西還回去、重新開單 */
export async function recoverStuckCommissions(client: Client): Promise<number> {
  const stuck = await client.commissionsCollection
    .find({
      status: "settling",
      $or: [{ settling_at: { $lt: new Date(Date.now() - STUCK_MS) } }, { settling_at: { $exists: false } }],
    })
    .limit(50)
    .toArray();
  for (const doc of stuck) {
    logger.warn(`commission ${doc.commission_id} 停在 settling，補處理`);
    if (doc.delivered) {
      await payHelper(client, doc);
      continue;
    }
    const released = await client.commissionsCollection.updateOne(
      { commission_id: doc.commission_id, status: "settling" },
      { $set: { status: "open", helperId: null }, $unset: { taken: "", settling_at: "" } },
    );
    if (!released.modifiedCount || !doc.helperId || !doc.taken) continue;
    const { materials, food, gear } = doc.taken;
    if (gear) {
      await jobService.addGear(client, doc.helperId, doc.guildId, gear, 1);
      continue;
    }
    await client.miningProfilesCollection.updateOne(
      { userId: doc.helperId, guildId: doc.guildId },
      materials
        ? { $inc: Object.fromEntries(materials.map((m) => [m.path, m.qty])) }
        : { $push: { food_bag: food! } },
    );
  }
  return stuck.length;
}
