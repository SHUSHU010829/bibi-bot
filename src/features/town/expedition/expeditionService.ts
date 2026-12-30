// 接力遠征的流程：開團 → 一棒一棒打 → 走完或到期時分配。
// 每一棒先把遠征標成 running 認領，避免兩個人同時打同一棒。
import type { Client } from "discord.js";
import { ObjectId } from "mongodb";
import { dungeon, town } from "../../../config";
import type { ExpeditionDoc, ExpeditionLeg, ExpeditionTactic, GearKey, SortieHaul } from "../../../types/db";
import type { MemberLike } from "../../../utils/memberRoles";
import grantCoins = require("../../economy/grantCoins");
import grantActivityXp = require("../../leveling/grantActivityXp");
import * as floorService from "../../dungeon/floorService";
import * as hpService from "../../dungeon/hpService";
import * as dungeonService from "../../mining/dungeonService";
import { getOrCreate } from "../../mining/miningProfile";
import logger = require("../../../utils/logger");
import { quotaKey, withUserLock } from "../../../utils/userLock";
import * as apService from "../apService";
import { applySellTaper } from "../sellTaper";
import { capItems } from "../deliver";
import { currentWeek } from "../roles";
import { unlocks } from "../unlocks";
import * as jobService from "../jobs/jobService";
import { hasTalent, perks, rareMultOf, type JobState } from "../jobs/jobRules";
import * as dungeonRun from "../sortie/dungeonRun";
import { emptyHaul, stochasticRound } from "../sortie/rules";
import { cfg, legMods, rollConditions, splitPool, tacticsFor, type LegMods } from "./expeditionRules";

export interface ExpeditionActor {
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

/** 認領超過這麼久就當作中斷了 */
const STUCK_MS = 10 * 60 * 1000;

/** 藏寶圖改的是第二棒 */
const MAP_LEG = 1;

export const legFee = (depth: number): number => (cfg().legFee as Record<string, number | undefined>)[String(depth)] ?? 0;

export const get = (client: Client, guildId: string, id: string) =>
  client.expeditionsCollection.findOne({ guildId, exp_id: id });

export const listOpen = (client: Client, guildId: string, limit = cfg().maxOpenPerGuild) =>
  client.expeditionsCollection
    .find({ guildId, status: { $in: ["open", "running"] }, expires_at: { $gt: new Date() } })
    .sort({ expires_at: 1 })
    .limit(limit)
    .toArray();

/** 有沒有別人開的團在等人（面板建議用） */
export async function hasRecruiting(client: Client, guildId: string, userId: string): Promise<boolean> {
  if (!cfg().enabled) return false;
  const docs = await listOpen(client, guildId);
  return docs.some((d) => d.leaderId !== userId && d.status === "open");
}

/** 這個人打得到的最深樓層（看礦坑主題的解鎖），不超過遠征深度 */
export async function runnerFloor(client: Client, userId: string, guildId: string, depth: number): Promise<number> {
  const profile = await getOrCreate(client, userId, guildId);
  const level = await dungeonService.getPlayerLevel(client, userId, guildId);
  for (let floor = depth; floor > 1; floor -= 1) {
    if (floorService.floorUnlockState(profile, level, "mine", floor).unlocked) return floor;
  }
  return 1;
}

export async function open(
  client: Client,
  actor: ExpeditionActor,
  { depth, channelId }: { depth: number; channelId: string },
): Promise<Result<{ doc: ExpeditionDoc }>> {
  const { userId, guildId } = actor;
  if (!cfg().enabled) return fail("遠征還沒開放", "這個玩法還沒開始。", "開放時會公告。");
  if (!cfg().depths.includes(depth)) return fail("沒有這個深度", "請從選單重新選。", "打 /鎮 重開。");
  if (!(await unlocks(client, userId, guildId)).expedition) {
    return fail("遠征還沒開放給你", `加入第 ${town.unlock.expeditionDay} 天起可以參加。`, "先出勤熟悉一下。");
  }
  const reach = await runnerFloor(client, userId, guildId, depth);
  if (reach < depth) {
    return fail("深度不夠", `解鎖條件：礦坑主題打到 ${depth}F\n目前：${reach}F`, "先開淺一點的，或去接別人的遠征。");
  }
  const active = { guildId, status: { $in: ["open", "running"] as ExpeditionDoc["status"][] }, expires_at: { $gt: new Date() } };
  if (await client.expeditionsCollection.findOne({ ...active, leaderId: userId })) {
    return fail("你已經開了一團", "一次只能當一團的隊長。", "先把它走完，或去接別人的。");
  }
  if ((await client.expeditionsCollection.countDocuments(active)) >= cfg().maxOpenPerGuild) {
    return fail("團開太多了", `全鎮同時最多 ${cfg().maxOpenPerGuild} 團。`, "先去接現有的團。");
  }
  const themes = (dungeon.themes as { id: string }[]).map((t) => t.id);
  const doc: ExpeditionDoc = {
    exp_id: new ObjectId().toString(),
    guildId,
    channelId,
    leaderId: userId,
    theme: themes[Math.floor(Math.random() * themes.length)],
    depth,
    conditions: rollConditions(cfg().legs),
    revealed: false,
    legs: [],
    status: "open",
    running_by: null,
    running_at: null,
    last_leg_at: null,
    created_at: new Date(),
    // 沒人打第一棒的團只留一下子，免得佔住名額
    expires_at: new Date(Date.now() + cfg().emptyTtlMs),
    settled_at: null,
  };
  const state = await jobService.getState(client, userId, guildId);
  if (hasTalent(state, "guide")) doc.revealed = true;
  await client.expeditionsCollection.insertOne({ ...doc });
  return { ok: true, doc };
}

/** 第二棒還沒開打、本來也不是寶藏室，隊長才能附圖 */
export const canAttachMap = (doc: ExpeditionDoc, userId: string) =>
  doc.leaderId === userId &&
  doc.status === "open" &&
  doc.legs.length <= MAP_LEG &&
  !doc.map_by &&
  doc.conditions[MAP_LEG] !== "treasure";

export async function attachMap(
  client: Client,
  { userId, guildId }: ExpeditionActor,
  id: string,
): Promise<Result<{ doc: ExpeditionDoc }>> {
  const doc = await get(client, guildId, id);
  if (!doc || !canAttachMap(doc, userId)) {
    return fail("這團不能附藏寶圖", "只有隊長能附，而且要在第二棒開打之前，一團一張。", "可以留到下一團，或在 /背包 自己打開。");
  }
  const taken = await client.miningProfilesCollection.updateOne(
    { userId, guildId, treasure_maps: { $gte: 1 } },
    { $inc: { treasure_maps: -1 } },
  );
  if (!taken.modifiedCount) {
    return fail("沒有藏寶圖", "需要 1 張，目前 0 張。", "收集 6 個藏寶圖碎片，到 /工坊 合成。");
  }
  const conditions = doc.conditions.map((c, i) => (i === MAP_LEG ? "treasure" : c));
  const written = await client.expeditionsCollection.findOneAndUpdate(
    { exp_id: id, status: "open", legs: { $size: doc.legs.length }, expires_at: { $gt: new Date() }, map_by: { $exists: false } },
    { $set: { map_by: userId, conditions } },
    { returnDocument: "after" },
  );
  if (!written) {
    await returnMap(client, guildId, userId);
    return fail("慢了一步", "剛好有人接棒或遠征結束了，藏寶圖已經還你。", "重開遠征列表看目前狀態。");
  }
  return { ok: true, doc: written };
}

const returnMap = (client: Client, guildId: string, userId: string) =>
  client.miningProfilesCollection.updateOne({ userId, guildId }, { $inc: { treasure_maps: 1 } });

export const mapWon = (doc: ExpeditionDoc) => !!doc.map_by && !!doc.legs[MAP_LEG]?.won;

export interface Choice {
  tactic: ExpeditionTactic;
  food: GearKey | null;
  kit: GearKey | null;
  /** null = 打得到的最深層 */
  floor: number | null;
  /** 畫面是第幾棒的（從 0 起） */
  leg: number;
}

/** 這一棒實際打幾樓：可以自己選淺的，不能超過打得到的 */
export const floorFor = (choice: Pick<Choice, "floor">, reach: number) =>
  choice.floor && choice.floor >= 1 && choice.floor < reach ? Math.floor(choice.floor) : reach;

export const tacticsNow = (doc: ExpeditionDoc, job: JobState, lowered: boolean, veteran = true) =>
  tacticsFor(doc.legs.length, {
    veteran,
    revealed: doc.revealed || hasTalent(job, "guide"),
    hasLoss: doc.legs.some((l) => !l.won),
    lowered,
  });

const modsFor = (doc: ExpeditionDoc, job: JobState, choice: Choice, reach: number): LegMods => {
  const floor = floorFor(choice, reach);
  const index = doc.legs.length;
  return legMods({
    legIndex: index,
    floor,
    condition: doc.conditions[index],
    previous: doc.legs[index - 1]?.tactic ?? null,
    tactic: choice.tactic,
    food: choice.food,
    kit: choice.kit,
    job: job.job,
    hunterEase: hasTalent(job, "hunter") ? perks().hunterEase : 0,
    explorerYield: hasTalent(job, "explorer") ? perks().explorerYield : 0,
    rareMult: rareMultOf(job),
    lowered: floor < reach,
  });
};

/** 這個人現在能不能接下一棒 */
export async function canRun(client: Client, actor: ExpeditionActor, doc: ExpeditionDoc): Promise<Problem | null> {
  const { userId, guildId } = actor;
  if (!cfg().enabled) return { title: "遠征暫時關閉", detail: "現在不能接棒。", hint: "已完成的棒次到期會照算。" };
  if (doc.status === "running") return { title: "有人正在打這一棒", detail: "等他打完。", hint: "幾秒後再按一次。" };
  if (doc.status !== "open" || doc.expires_at.getTime() <= Date.now() || doc.legs.length >= cfg().legs) {
    return { title: "這趟遠征結束了", detail: "已經走完或過期。", hint: "看看其他團，或自己開一團。" };
  }
  if (!(await unlocks(client, userId, guildId)).expedition) {
    return { title: "遠征還沒開放給你", detail: `加入第 ${town.unlock.expeditionDay} 天起可以參加。`, hint: "先出勤熟悉一下。" };
  }
  const previous = doc.legs[doc.legs.length - 1];
  if (previous?.userId === userId && doc.last_leg_at) {
    const openAt = doc.last_leg_at.getTime() + cfg().soloDelayMs;
    if (Date.now() < openAt) {
      return {
        title: "這一棒先留給別人",
        detail: `上一棒是你打的，<t:${Math.floor(openAt / 1000)}:R> 起才能自己接。`,
        hint: "找人接棒，接力還有加成。",
      };
    }
  }
  const profile = await getOrCreate(client, userId, guildId);
  const club = await dungeonService.getMemberClub(client, userId, guildId);
  const level = await dungeonService.getPlayerLevel(client, userId, guildId);
  const hpMax = await dungeonService.effectiveHpMax(client, { userId, guildId, profile, club, level });
  if (hpService.resolveHp(profile, hpMax).hp < 1) {
    return { title: "血量歸零", detail: "現在上場會直接倒下。", hint: "喝藥水，或等血量自然回復。" };
  }
  return null;
}

/** 有沒有打過遠征：打過的人才看得到「偵查」 */
export const isVeteran = async (client: Client, userId: string, guildId: string) =>
  !!(await client.expeditionsCollection.findOne({ guildId, "legs.userId": userId }));

/** 出發前畫面要的資訊。戰術在目前條件下不能用時換成第一個能用的。 */
export async function preview(client: Client, actor: ExpeditionActor, doc: ExpeditionDoc, wanted: Choice) {
  const job = await jobService.getState(client, actor.userId, actor.guildId);
  const reach = await runnerFloor(client, actor.userId, actor.guildId, doc.depth);
  const floor = floorFor(wanted, reach);
  const veteran = await isVeteran(client, actor.userId, actor.guildId);
  const tactics = tacticsNow(doc, job, floor < reach, veteran);
  const choice: Choice = tactics.includes(wanted.tactic) ? wanted : { ...wanted, tactic: tactics[0] };
  const mods = modsFor(doc, job, choice, reach);
  const winRate = await dungeonRun.winOdds(client, actor, { theme: doc.theme, floor }, mods.boost);
  const gear = await jobService.gearOf(client, actor.userId, actor.guildId);
  return { choice, tactics, mods, floor, reach, winRate, gear };
}

const scale = (haul: SortieHaul, pct: number) => {
  const items: Record<string, number> = {};
  for (const [field, qty] of Object.entries(haul.items)) {
    const value = stochasticRound(qty * pct);
    if (value > 0) items[field] = value;
  }
  const coins = Math.floor(Object.values(haul.coins).reduce((s, v) => s + v, 0) * pct);
  return { items, coins };
};

const minus = (a: { items: Record<string, number>; coins: number }, b: { items: Record<string, number>; coins: number }) => {
  const items: Record<string, number> = {};
  for (const [field, qty] of Object.entries(a.items)) {
    const left = qty - (b.items[field] || 0);
    if (left > 0) items[field] = left;
  }
  return { items, coins: a.coins - b.coins };
};

/** 把認領中的棒次放回去，扣掉的行動力、道具、裝備費一起退。只有真的放開的那一次會退。 */
async function releaseClaim(client: Client, guildId: string, filter: Record<string, unknown>): Promise<void> {
  const before = await client.expeditionsCollection.findOneAndUpdate(
    filter,
    { $set: { status: "open", running_by: null, running_at: null }, $unset: { pending: "" } },
    { returnDocument: "before" },
  );
  const userId = before?.running_by;
  const pending = before?.pending;
  if (!userId || !pending) return;
  if (pending.ap) await apService.refund(client, { userId, guildId }, pending.ap);
  for (const key of pending.gear) await jobService.addGear(client, userId, guildId, key, 1);
  if (pending.fee) {
    await grantCoins(client, { userId, guildId, amount: pending.fee, source: "expedition_refund", meta: { expId: before.exp_id } });
  }
}

export interface LegResult {
  doc: ExpeditionDoc;
  leg: ExpeditionLeg;
  settlement: Settlement | null;
}

export async function runLeg(
  client: Client,
  actor: ExpeditionActor,
  id: string,
  choice: Choice,
): Promise<Result<LegResult>> {
  const { userId, guildId } = actor;
  const doc = await get(client, guildId, id);
  if (!doc) return fail("找不到這趟遠征", "可能已經結束很久了。", "打 /鎮 看現有的團。");
  const problem = await canRun(client, actor, doc);
  if (problem) return { ok: false, problem };
  const index = doc.legs.length;
  if (choice.leg !== index) return fail("這一棒剛被接走", "路況已經不一樣了。", "按「接下一棒」看新的。");
  const reach = await runnerFloor(client, userId, guildId, doc.depth);
  const floor = floorFor(choice, reach);
  if (!tacticsNow(doc, await jobService.getState(client, userId, guildId), floor < reach).includes(choice.tactic)) {
    return fail("戰術不能用在這一棒", "請重新選。", "按「接下一棒」重開。");
  }

  const claimedAt = new Date();
  const claimed = await client.expeditionsCollection.updateOne(
    { exp_id: id, status: "open", legs: { $size: index }, conditions: doc.conditions },
    { $set: { status: "running", running_by: userId, running_at: claimedAt, pending: { ap: 0, gear: [], fee: 0 } } },
  );
  if (!claimed.modifiedCount) return fail("慢了一步", "這一棒剛剛被別人接走了。", "看看下一棒。");

  const mine = { exp_id: id, status: "running" as const, running_by: userId, running_at: claimedAt };
  const release = () => releaseClaim(client, guildId, mine);
  const cost = town.actionPoints.tripCost;
  // 裝備費照自己打的樓層收，低階的人接深團不用付深團的價
  const fee = legFee(floor);
  const spent = await apService.spend(client, actor, cost);
  if (!spent.ok) {
    await release();
    return spent.reason === "not_enough"
      ? fail("行動力不夠", `一棒要 ${cost} 點，目前 ${spent.status.ap} 點。`, "每小時回 1 點，或用行動力補給。")
      : fail("剛剛同時有別的操作", "行動力沒有扣。", "請再按一次。");
  }
  await client.expeditionsCollection.updateOne(mine, { $set: { "pending.ap": cost } });

  for (const key of [choice.food, choice.kit]) {
    if (!key) continue;
    if (!(await jobService.takeGear(client, userId, guildId, key))) {
      await release();
      return fail("道具不夠", "你選的道具已經用完了。", "重新按「接下一棒」。");
    }
    await client.expeditionsCollection.updateOne(mine, { $push: { "pending.gear": key } });
  }

  // 開打前就扣裝備費：打鬥期間把錢花掉也不會欠著
  const short = await withUserLock(quotaKey(guildId, userId), async () => {
    const balance = (await client.userCoinsCollection.findOne({ userId, guildId }))?.totalCoins || 0;
    if (balance < fee) return balance;
    const paid = await grantCoins(client, {
      userId,
      guildId,
      username: actor.username,
      member: actor.member,
      amount: -fee,
      source: "expedition_fee",
      meta: { expId: id },
    });
    if (!paid) return balance;
    await client.expeditionsCollection.updateOne(mine, { $set: { "pending.fee": fee } });
    return null;
  });
  if (short !== null) {
    await release();
    return fail("逼幣不夠", `這一棒的裝備費要 ${n(fee)}，目前 ${n(short)}。`, "先賺一些再來。");
  }

  let leg: ExpeditionLeg;
  let revealed = doc.revealed;
  let xp = 0;
  try {
    const job = await jobService.getState(client, userId, guildId);
    const mods = modsFor(doc, job, choice, reach);
    const spot = { theme: doc.theme, floor };
    const haul = emptyHaul();
    const battle = await dungeonRun.runBattles(client, actor, haul, spot, mods.boost, null, { recordFloor: false });
    const won = battle.wins === battle.battles;

    const def = dungeonRun.floorDef(spot);
    const profile = await getOrCreate(client, userId, guildId);
    const rolls = stochasticRound(cfg().legPortions * town.sortie.dungeon.lootRollsPerPortion * mods.yieldMult);
    dungeonRun.rollSpoils(profile, spot.theme, haul, rolls, def?.rewardMultiplier || 1, {
      rare: mods.rare,
      hot: false,
      rareMult: mods.rareMult,
    });
    for (const source of Object.keys(haul.coins)) haul.coins[source] = Math.floor(haul.coins[source] * mods.coinMult);
    xp = haul.xp;

    const full = scale(haul, 1);
    const kept = won ? full : scale(haul, cfg().failKeepPct);
    const bonus = won && mods.bonusPct ? scale(haul, mods.bonusPct) : { items: {}, coins: 0 };
    const held = won && mods.heldPct ? scale(haul, mods.heldPct) : undefined;
    const report = [...battle.lines];
    if (mods.countered) report.push("✨ 你的職業剛好剋制這段路況");
    leg = {
      userId,
      tactic: choice.tactic,
      won,
      floor,
      items: kept.items,
      coins: kept.coins,
      bonus,
      ...(held ? { held } : {}),
      junior: reach < doc.depth,
      lost: won ? { items: {}, coins: 0 } : minus(full, kept),
      report,
    };
    revealed = revealed || choice.tactic === "scout" || hasTalent(job, "guide");
  } catch (error) {
    await release();
    throw error;
  }

  const done = index + 1 >= cfg().legs;
  const written = await client.expeditionsCollection.findOneAndUpdate(
    mine,
    {
      $push: { legs: leg },
      $set: {
        status: done ? "settling" : "open",
        running_by: null,
        running_at: null,
        last_leg_at: new Date(),
        revealed,
        ...(index === 0 ? { expires_at: new Date(doc.created_at.getTime() + cfg().ttlMs) } : {}),
      },
      $unset: { pending: "" },
    },
    { returnDocument: "after" },
  );
  if (!written) return fail("這一棒沒記上", "打太久被系統收回了，扣掉的東西會退給你。", "打 /鎮 看目前狀態。");

  await jobService.addXp(client, userId, guildId, town.jobs.xp.expeditionLeg);
  if (xp > 0) {
    await grantActivityXp(client, "dungeon", { userId, guildId, username: actor.username, member: actor.member, amount: xp, meta: { town: true } })
      .catch((e) => logger.error(`expedition xp: ${e}`));
  }
  const settlement = done ? await distribute(client, written) : null;
  return { ok: true, doc: written, leg, settlement };
}

export interface Settlement {
  doc: ExpeditionDoc;
  payouts: NonNullable<ExpeditionDoc["payouts"]>;
  mentors: string[];
}

/** 隊裡有人打得比遠征深度淺時，其他人拿帶人加給（每週有次數上限） */
async function claimMentors(client: Client, doc: ExpeditionDoc): Promise<Set<string>> {
  if (doc.mentors) return new Set(doc.mentors);
  const juniors = new Set(doc.legs.filter((l) => l.junior).map((l) => l.userId));
  const mentors = new Set<string>();
  if (!juniors.size) return mentors;
  const week = currentWeek();
  for (const userId of new Set(doc.legs.map((l) => l.userId))) {
    if (juniors.has(userId)) continue;
    await apService.getOrCreateTownProfile(client, userId, doc.guildId);
    await client.townProfilesCollection.updateOne(
      { userId, guildId: doc.guildId, mentor_week: { $ne: week } },
      { $set: { mentor_week: week, mentor_count: 0 } },
    );
    const res = await client.townProfilesCollection.updateOne(
      { userId, guildId: doc.guildId, mentor_count: { $lt: cfg().mentorWeeklyLimit } },
      { $inc: { mentor_count: 1 } },
    );
    if (res.modifiedCount) mentors.add(userId);
  }
  await client.expeditionsCollection.updateOne({ exp_id: doc.exp_id }, { $set: { mentors: [...mentors] } });
  return mentors;
}

/** 狀態已是 settling 的遠征：先把整份帳寫下來，再逐筆發放 */
async function distribute(client: Client, doc: ExpeditionDoc): Promise<Settlement> {
  const mentors = await claimMentors(client, doc);
  const payouts = splitPool(doc.legs, mentors).map((s) => ({ ...s, paid: false }));
  if (mapWon(doc)) {
    if (!payouts.some((p) => p.userId === doc.map_by)) {
      payouts.push({ userId: doc.map_by!, items: {}, coins: 0, legs: 0, paid: false });
    }
    for (const p of payouts) p.coins += cfg().mapCoins + (p.userId === doc.map_by ? cfg().mapOwnerCoins : 0);
  }
  await client.expeditionsCollection.updateOne({ exp_id: doc.exp_id }, { $set: { payouts } });
  await payOut(client, { ...doc, payouts });
  return { doc, payouts, mentors: [...mentors] };
}

async function payOut(client: Client, doc: ExpeditionDoc): Promise<void> {
  const id = doc.exp_id;
  const { guildId } = doc;
  for (const [i, share] of (doc.payouts || []).entries()) {
    // 先標記再發：中斷後重跑寧可漏一筆（流水查得到）也不重複發
    const marked = await client.expeditionsCollection.updateOne(
      { exp_id: id, [`payouts.${i}.paid`]: false },
      { $set: { [`payouts.${i}.paid`]: true } },
    );
    if (!marked.modifiedCount) continue;
    const { userId } = share;
    try {
      const profile = await getOrCreate(client, userId, guildId);
      const { inc, overflowByOre } = capItems(profile, share.items);
      if (Object.keys(inc).length) {
        await client.miningProfilesCollection.updateOne({ userId, guildId }, { $inc: inc, $set: { updatedAt: new Date() } });
      }
      let overflow = 0;
      for (const [key, gross] of Object.entries(overflowByOre)) {
        overflow += (await applySellTaper(client, userId, guildId, `ore_${key}`, gross)).total;
      }
      if (overflow > 0) {
        await grantCoins(client, { userId, guildId, amount: overflow, source: "mine_overflow", meta: { expId: id } });
      }
      if (share.coins > 0) {
        await grantCoins(client, { userId, guildId, amount: share.coins, source: "dungeon", meta: { expId: id } });
      }
    } catch (error) {
      logger.error(`expedition ${id} 發放給 ${userId}: ${error}\n${JSON.stringify(share)}`);
    }
  }
  await client.expeditionsCollection.updateOne(
    { exp_id: id, status: "settling" },
    { $set: { status: "done", settled_at: new Date() } },
  );
}

/** 到期的照已完成的棒次發獎；中斷的接回去。回傳要補公告的結果。 */
export async function sweep(client: Client): Promise<Settlement[]> {
  const stale = new Date(Date.now() - STUCK_MS);
  const results: Settlement[] = [];
  const each = async (docs: ExpeditionDoc[], work: (doc: ExpeditionDoc) => Promise<void>) => {
    for (const doc of docs) {
      await work(doc).catch((e) => logger.error(`expedition ${doc.exp_id} 收尾: ${e}`));
    }
  };

  const running = await client.expeditionsCollection.find({ status: "running", running_at: { $lt: stale } }).limit(20).toArray();
  await each(running, (doc) =>
    releaseClaim(client, doc.guildId, { exp_id: doc.exp_id, status: "running", running_at: doc.running_at }),
  );

  const stuck = await client.expeditionsCollection.find({ status: "settling", last_leg_at: { $lt: stale } }).limit(20).toArray();
  await each(stuck, async (doc) => {
    logger.warn(`expedition ${doc.exp_id} 停在 settling，補處理`);
    if (doc.payouts) {
      await payOut(client, doc);
      results.push({ doc, payouts: doc.payouts, mentors: doc.mentors ?? [] });
    } else {
      results.push(await distribute(client, doc));
    }
  });

  const expired = await client.expeditionsCollection.find({ status: "open", expires_at: { $lte: new Date() } }).limit(20).toArray();
  await each(expired, async (doc) => {
    const claimed = await client.expeditionsCollection.updateOne(
      { exp_id: doc.exp_id, status: "open" },
      // last_leg_at 讓中斷補處理認得這筆
      { $set: { status: doc.legs.length ? "settling" : "done", last_leg_at: new Date(), ...(doc.legs.length ? {} : { settled_at: new Date() }) } },
    );
    // 寶藏室還沒開打就散團，圖還給隊長
    if (claimed.modifiedCount && doc.map_by && doc.legs.length <= MAP_LEG) await returnMap(client, doc.guildId, doc.map_by);
    if (claimed.modifiedCount && doc.legs.length) results.push(await distribute(client, doc));
  });
  return results;
}

/** 本週接過幾棒別人開的遠征（任務用） */
export const relayCount = (client: Client, userId: string, guildId: string, since: Date) =>
  client.expeditionsCollection.countDocuments({ guildId, created_at: { $gte: since }, leaderId: { $ne: userId }, "legs.userId": userId });

