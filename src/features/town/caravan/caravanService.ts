// 商隊：出資 → 公告募護衛（劫匪暗中加入）→ 時間到結算。
import type { Client } from "discord.js";
import { ObjectId } from "mongodb";
import { town } from "../../../config";
import type { CaravanDoc } from "../../../types/db";
import type { MemberLike } from "../../../utils/memberRoles";
import grantCoins = require("../../economy/grantCoins");
import logger = require("../../../utils/logger");
import * as jobService from "../jobs/jobService";
import { hasTalent, perks, type JobState } from "../jobs/jobRules";
import * as apService from "../apService";
import * as roles from "../roles";
import { unlocks } from "../unlocks";
import { cfg, feeOf, resolveCaravan, type CaravanOutcome } from "./settlement";

export interface CaravanActor {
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
const n = (v: number) => v.toLocaleString();

export const cargoChoices = (max = cfg().maxCargo) => {
  const { minCargo, cargoStep } = cfg();
  const out: number[] = [];
  for (let v = minCargo; v <= max; v += cargoStep) out.push(v);
  return out;
};

export const earnCapOf = (job: JobState) => (hasTalent(job, "veteran") ? perks().veteranEarnCap : cfg().weeklyEarnCap);

export const maxCargoOf = (job: JobState) => (hasTalent(job, "big_cargo") ? perks().bigCargo : cfg().maxCargo);

const createdThisWeek = (client: Client, actor: CaravanActor) =>
  client.caravansCollection.countDocuments({ guildId: actor.guildId, week: roles.currentWeek(), ownerId: actor.userId });

const joinedThisWeek = (client: Client, actor: CaravanActor) =>
  client.caravansCollection.countDocuments({
    guildId: actor.guildId,
    week: roles.currentWeek(),
    $or: [{ "escorts.userId": actor.userId }, { "raiders.userId": actor.userId }],
  });

async function balanceOf(client: Client, actor: CaravanActor): Promise<number> {
  const doc = await client.userCoinsCollection.findOne({ userId: actor.userId, guildId: actor.guildId });
  return doc?.totalCoins || 0;
}

/** settling 超過這麼久就當作中斷了 */
const STUCK_MS = 10 * 60 * 1000;

async function pay(
  client: Client,
  guildId: string,
  userId: string,
  amount: number,
  source: "caravan_payout" | "caravan_refund",
  caravanId: string,
): Promise<void> {
  if (amount <= 0) return;
  await grantCoins(client, { userId, guildId, amount, source, meta: { caravanId } }).catch((e) =>
    logger.error(`caravan ${caravanId} ${source} ${amount} → ${userId}: ${e}`),
  );
}

const charge = (client: Client, actor: CaravanActor, amount: number, caravanId: string) =>
  grantCoins(client, {
    userId: actor.userId,
    guildId: actor.guildId,
    username: actor.username,
    member: actor.member,
    amount: -amount,
    source: "caravan_escrow",
    meta: { caravanId },
  });

export async function create(
  client: Client,
  actor: CaravanActor,
  { cargo, recruit, channelId }: { cargo: number; recruit: boolean; channelId: string },
): Promise<Result<{ doc: CaravanDoc }>> {
  const job = await jobService.getState(client, actor.userId, actor.guildId);
  if (!cargoChoices(maxCargoOf(job)).includes(cargo)) return fail("貨款不在範圍內", "請從選單重新選。", "打 /鎮 重開。");
  if (!(await unlocks(client, actor.userId, actor.guildId)).caravan) {
    return fail("商隊還沒開放給你", `加入第 ${town.unlock.caravanDay} 天起可以發商隊。`, "先出勤熟悉一下。");
  }
  const created = await createdThisWeek(client, actor);
  if (created >= cfg().weeklyCreate) {
    return fail("這週的商隊發完了", `每週 ${cfg().weeklyCreate} 支，你已經發了 ${created} 支。`, "下週一重置。");
  }
  const fee = feeOf(cargo);
  const balance = await balanceOf(client, actor);
  if (balance < cargo + fee) {
    return fail("逼幣不夠", `需要 ${n(cargo + fee)}（貨款 ${n(cargo)} + 出發費 ${n(fee)}），目前 ${n(balance)}。`, "選小一點的貨款。");
  }
  const doc: CaravanDoc = {
    caravan_id: new ObjectId().toString(),
    guildId: actor.guildId,
    channelId,
    ownerId: actor.userId,
    cargo,
    fee,
    recruit,
    hidden: hasTalent(job, "smuggle"),
    fee_refundable: job.job === "merchant",
    escort_bonus: hasTalent(job, "generous") ? perks().generousPay : 0,
    escorts: [],
    raiders: [],
    status: "open",
    week: roles.currentWeek(),
    created_at: new Date(),
    departs_at: new Date(Date.now() + cfg().departMs),
    settled_at: null,
  };
  if (!(await charge(client, actor, cargo + fee, doc.caravan_id))) {
    return fail("扣款失敗", "逼幣沒有被扣走。", "請再試一次。");
  }
  try {
    await client.caravansCollection.insertOne({ ...doc });
  } catch (error) {
    await pay(client, doc.guildId, doc.ownerId, cargo + fee, "caravan_refund", doc.caravan_id);
    throw error;
  }
  await jobService.addXp(client, actor.userId, actor.guildId, town.jobs.xp.caravanCreate, "merchant");
  return { ok: true, doc };
}

export const getCaravan = (client: Client, guildId: string, id: string) =>
  client.caravansCollection.findOne({ guildId, caravan_id: id });

export const listOpen = (client: Client, guildId: string, limit = 4) =>
  client.caravansCollection
    .find({ guildId, status: "open", departs_at: { $gt: new Date() } })
    .sort({ departs_at: 1 })
    .limit(limit)
    .toArray();

export async function join(
  client: Client,
  actor: CaravanActor,
  id: string,
  side: "escort" | "raid",
): Promise<Result<{ doc: CaravanDoc }>> {
  const { userId, guildId } = actor;
  const closed = fail("加入不了", "這支商隊已經出發，或人數滿了。", "看看其他商隊。");
  const doc = await getCaravan(client, guildId, id);
  if (!doc || doc.status !== "open" || doc.departs_at.getTime() <= Date.now()) return closed;
  if (doc.ownerId === userId) return fail("這是你的商隊", "貨主不能當護衛或劫匪。", "等其他人加入。");
  if ([...doc.escorts, ...doc.raiders].some((p) => p.userId === userId)) {
    return fail("你已經加入了", "一支商隊只能選一邊。", "等結算公告。");
  }
  const role = await roles.getRole(client, userId, guildId);
  if (side === "raid" && role !== "thief") {
    return fail("只有盜賊能劫商隊", "你這週不是盜賊。", "在 /鎮 的「身分」選盜賊（每週一次）。");
  }
  if (side === "escort" && !doc.recruit) return fail("這支商隊不招護衛", "貨主決定自己走。", "看看其他商隊。");
  if (side === "escort" && role === "thief" && !town.roles.thiefCanEscort) {
    return fail("盜賊不能當護衛", "你這週是盜賊，沒有人敢把貨交給你顧。", "改去埋伏，或下週換身分。");
  }
  const unlock = await unlocks(client, userId, guildId);
  if (!unlock.caravan) {
    return fail("商隊還沒開放給你", `加入第 ${town.unlock.caravanDay} 天起可以跟商隊。`, "先出勤熟悉一下。");
  }
  const max = side === "escort" ? cfg().maxEscorts : cfg().maxRaiders;
  const list = side === "escort" ? "escorts" : "raiders";
  if (doc[list].length >= max) return closed;
  const joined = await joinedThisWeek(client, actor);
  if (joined >= cfg().weeklyJoin) {
    return fail("這週加入次數用完了", `每週最多 ${cfg().weeklyJoin} 次，你已經 ${joined} 次。`, "下週一重置。");
  }
  // 新手第一次護衛免押金
  const free = side === "escort" && unlock.newbie && !(await client.caravansCollection.findOne({ guildId, "escorts.userId": userId }));
  const deposit = free ? 0 : cfg().deposit;
  const balance = await balanceOf(client, actor);
  if (balance < deposit) return fail("押金不夠", `需要 ${n(deposit)}，目前 ${n(balance)}。`, "先賺一些再來。");
  if (deposit > 0 && !(await charge(client, actor, deposit, id))) return fail("扣款失敗", "押金沒有被扣走。", "請再試一次。");

  const entry = side === "escort" ? { userId, constable: role === "constable", deposit } : { userId };
  const res = await client.caravansCollection.updateOne(
    {
      caravan_id: id,
      status: "open",
      departs_at: { $gt: new Date() },
      "escorts.userId": { $ne: userId },
      "raiders.userId": { $ne: userId },
      [`${list}.${max - 1}`]: { $exists: false },
    },
    { $push: { [list]: entry } } as never,
  );
  if (!res.modifiedCount) {
    await pay(client, guildId, userId, deposit, "caravan_refund", id);
    return closed;
  }
  return { ok: true, doc: (await getCaravan(client, guildId, id))! };
}

/** 套週上限：回傳這次能拿到的利潤或酬勞，並記到累計裡 */
async function claimEarning(client: Client, guildId: string, userId: string, amount: number): Promise<number> {
  if (amount <= 0) return 0;
  const profile = await apService.getOrCreateTownProfile(client, userId, guildId);
  const week = roles.currentWeek();
  const earned = profile.caravan_week === week ? profile.caravan_earned || 0 : 0;
  const job = await jobService.getState(client, userId, guildId);
  const cap = earnCapOf(job);
  const allowed = Math.max(0, Math.min(amount, cap - earned));
  await client.townProfilesCollection.updateOne(
    { userId, guildId },
    { $set: { caravan_week: week, caravan_earned: earned + allowed } },
  );
  return allowed;
}

export interface CaravanResult {
  doc: CaravanDoc;
  outcome: CaravanOutcome;
  ownerPay: number;
  escortPays: { userId: string; pay: number }[];
  /** 劫匪實際淨賺（押金退回不算），被每週上限擋到的會標記 */
  raiderPays?: { userId: string; pay: number; capped: boolean }[];
}

export async function settle(client: Client, doc: CaravanDoc, rng: () => number = Math.random): Promise<CaravanResult | null> {
  const claimed = await client.caravansCollection.findOneAndUpdate(
    { caravan_id: doc.caravan_id, status: "open" },
    { $set: { status: "settling", settling_at: new Date() } },
    { returnDocument: "after" },
  );
  if (!claimed) return null;
  const outcome = resolveCaravan(claimed, rng);
  const { guildId, caravan_id: id } = claimed;

  const principal = claimed.cargo + claimed.fee;
  const profit = outcome.ownerGross - principal;
  // 行商：有護衛上路就退出發費，不算進利潤上限
  const feeBack = claimed.fee_refundable && claimed.escorts.length ? claimed.fee : 0;
  const ownerPay =
    (profit > 0 ? principal + (await claimEarning(client, guildId, claimed.ownerId, profit)) : outcome.ownerGross) + feeBack;
  const payouts = [{ userId: claimed.ownerId, amount: ownerPay, paid: false }];

  const escortPays: CaravanResult["escortPays"] = [];
  for (const escort of claimed.escorts) {
    // 捕快的加成由系統出，一樣算進週上限
    const bonus = escort.constable ? 1 + town.roles.constableRewardBonus : 1;
    const wage = await claimEarning(
      client,
      guildId,
      escort.userId,
      Math.floor(outcome.escortPay * bonus * (1 + (claimed.escort_bonus || 0))),
    );
    const returned = outcome.raided ? 0 : (escort.deposit ?? cfg().deposit) + outcome.escortShare;
    payouts.push({ userId: escort.userId, amount: wage + returned, paid: false });
    escortPays.push({ userId: escort.userId, pay: wage });
  }
  const raiderPays: NonNullable<CaravanResult["raiderPays"]> = [];
  for (const raider of claimed.raiders) {
    // 押金退回不算收入，搶到的部分算進週上限
    const loot = outcome.raided
      ? await claimEarning(client, guildId, raider.userId, outcome.raiderTake - cfg().deposit)
      : 0;
    if (outcome.raided) {
      raiderPays.push({ userId: raider.userId, pay: loot, capped: loot < outcome.raiderTake - cfg().deposit });
    }
    const amount = outcome.raided ? cfg().deposit + loot : outcome.raiderTake;
    payouts.push({ userId: raider.userId, amount, paid: false });
  }
  // 先把整份帳寫下來，發到一半中斷才接得回去
  const summary = { outcome, ownerPay, escortPays, raiderPays };
  await client.caravansCollection.updateOne(
    { caravan_id: id },
    { $set: { payouts, raided: outcome.raided, summary } },
  );
  await payOut(client, { ...claimed, payouts });
  if (!outcome.raided) {
    for (const escort of claimed.escorts) await jobService.addXp(client, escort.userId, guildId, town.jobs.xp.caravanEscort);
  }
  return { doc: claimed, ...summary };
}

async function payOut(client: Client, doc: CaravanDoc): Promise<void> {
  const id = doc.caravan_id;
  for (const [i, payout] of (doc.payouts || []).entries()) {
    // 先標記再發：中斷後重跑寧可漏一筆（流水查得到）也不重複發
    const marked = await client.caravansCollection.updateOne(
      { caravan_id: id, [`payouts.${i}.paid`]: false },
      { $set: { [`payouts.${i}.paid`]: true } },
    );
    if (marked.modifiedCount) await pay(client, doc.guildId, payout.userId, payout.amount, "caravan_payout", id);
  }
  await client.caravansCollection.updateOne(
    { caravan_id: id, status: "settling" },
    { $set: { status: "done", settled_at: new Date() } },
  );
}

/** 結算到一半被中斷：帳寫好了就補發，還沒寫就退回待結算。回傳補發完、要補公告的結果 */
export async function recoverStuckCaravans(client: Client): Promise<CaravanResult[]> {
  const stuck = await client.caravansCollection
    .find({
      status: "settling",
      $or: [{ settling_at: { $lt: new Date(Date.now() - STUCK_MS) } }, { settling_at: { $exists: false } }],
    })
    .limit(30)
    .toArray();
  const results: CaravanResult[] = [];
  for (const doc of stuck) {
    logger.warn(`caravan ${doc.caravan_id} 停在 settling，補處理`);
    if (!doc.payouts) {
      await client.caravansCollection.updateOne({ caravan_id: doc.caravan_id, status: "settling" }, { $set: { status: "open" } });
      continue;
    }
    await payOut(client, doc);
    if (doc.summary) results.push({ doc, ...doc.summary });
  }
  return results;
}

export async function settleDue(client: Client): Promise<CaravanResult[]> {
  const due = await client.caravansCollection
    .find({ status: "open", departs_at: { $lte: new Date() } })
    .limit(30)
    .toArray();
  const results: CaravanResult[] = [];
  for (const doc of due) {
    const result = await settle(client, doc).catch((e) => {
      logger.error(`caravan ${doc.caravan_id} 結算: ${e}`);
      return null;
    });
    if (result) results.push(result);
  }
  return results;
}
