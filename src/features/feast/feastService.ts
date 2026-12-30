// 我請客：玩家自掏腰包開一桌，全服按按鈕入座，坐滿指定人數就上菜。花的錢直接銷毀。
import { ObjectId } from "mongodb";
import { DateTime } from "luxon";
import type { Client } from "discord.js";
import { feast as cfg } from "../../config";
import type { FeastDoc, FeastSeat } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");
import grantCoins = require("../economy/grantCoins");
import grantXp = require("../leveling/grantXp");
import { checkServerTenure } from "../economy/eligibility";
import * as gameTitleService from "../gameTitles/gameTitleService";
import { getOrCreate as getMiningProfile } from "../mining/miningProfile";
import { getItem } from "../shop/catalog";

const TZ = "Asia/Taipei";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const n = (v: number) => v.toLocaleString();

export interface Tier {
  id: string;
  name: string;
  emoji: string;
  price: number;
  /** null = 不限座位 */
  seats: number | null;
  dishes: string[];
  upgradeTo?: string;
  customName?: boolean;
  hostTitle?: { id: string; days: number };
}

export interface Dish {
  id: string;
  /** 坐到幾個人上菜 */
  need: number;
  label: string;
  xp?: number;
  potion?: number;
  title?: { id: string; days: number };
}

export interface Actor {
  userId: string;
  guildId: string;
  username?: string;
  member?: MemberLike;
}

export interface Problem {
  title: string;
  detail: string;
  hint: string;
}
type Fail = { ok: false; problem: Problem };
const fail = (title: string, detail: string, hint: string): Fail => ({ ok: false, problem: { title, detail, hint } });

export const tiers = cfg.tiers as Tier[];
export const tierOf = (id: string) => tiers.find((t) => t.id === id);
export const dishesOf = (tier: Tier) => (cfg.dishes as Dish[]).filter((d) => tier.dishes.includes(d.id));
export const unlockedDishes = (doc: Pick<FeastDoc, "tier" | "seats">) =>
  dishesOf(tierOf(doc.tier)!).filter((d) => doc.seats.length >= d.need);

/** 能加菜的話，升到哪一檔、補多少差價 */
export function upgradeOf(doc: Pick<FeastDoc, "tier">): { tier: Tier; cost: number } | null {
  const from = tierOf(doc.tier)!;
  const to = from.upgradeTo && tierOf(from.upgradeTo);
  return to ? { tier: to, cost: to.price - from.price } : null;
}

/** 桌名會公開顯示，拿掉能標記人、排版或貼連結的字元 */
export const cleanTableName = (raw: string) =>
  raw.replace(/[<>@#*_`~|\\[\]():/]/g, "").replace(/\s+/g, " ").trim().slice(0, cfg.tableNameMaxLength);

const taipeiDay = () => DateTime.now().setZone(TZ).toFormat("yyyy-MM-dd");

const balanceOf = async (client: Client, { userId, guildId }: Actor) =>
  (await client.userCoinsCollection.findOne({ userId, guildId }))?.totalCoins || 0;

/** 付款記號跟餘額寫在同一次更新，重啟後查得到到底扣了沒 */
const payKey = (feastId: string) => `feast:${feastId}`;

/** 有扣到錢才退，重複呼叫也只退一次 */
async function refundIfPaid(client: Client, payer: { userId: string; guildId: string }, amount: number, key: string) {
  const paid = await client.userCoinsCollection.findOne({ userId: payer.userId, guildId: payer.guildId, once_keys: key });
  if (!paid) return;
  await grantCoins(client, {
    userId: payer.userId,
    guildId: payer.guildId,
    amount,
    source: "feast_refund",
    meta: { key },
    onceKey: `${key}:refund`,
  });
}

/** 扣款；沒扣成回傳原因。呼叫端遇到失敗或例外都要接 refundIfPaid。 */
async function charge(client: Client, actor: Actor, amount: number, key: string): Promise<Fail | null> {
  const balance = await balanceOf(client, actor);
  const poor = (have: number) =>
    fail("逼幣不夠", `需要 ${n(amount)}，你有 ${n(have)}，還差 ${n(amount - have)}。`, "選便宜一點的，或等存夠了再來。");
  if (balance < amount) return poor(balance);
  const paid = await grantCoins(client, { ...actor, amount: -amount, source: "feast_host", meta: { key }, onceKey: key });
  if (!paid) return fail("扣款失敗", "逼幣沒有被扣走。", "請再試一次。");
  // 查餘額到扣款之間錢可能被花掉
  if ("doc" in paid && paid.doc.totalCoins < 0) return poor(paid.doc.totalCoins + amount);
  return null;
}

/** 佔用一檔的時段。佔到回傳原本的時間（失敗時還回去），沒佔到回傳下次可以開的時間。 */
async function takeSlot(client: Client, guildId: string, tier: string): Promise<{ previous: Date } | { nextAt: Date }> {
  const now = new Date();
  await client.feastSlotsCollection
    .updateOne({ guildId, tier }, { $setOnInsert: { guildId, tier, next_at: new Date(0) } }, { upsert: true })
    .catch((e) => {
      if (e?.code !== 11000) throw e;
    });
  const before = await client.feastSlotsCollection.findOneAndUpdate(
    { guildId, tier, next_at: { $lte: now } },
    { $set: { next_at: new Date(now.getTime() + cfg.sameTierGapHours * HOUR_MS) } },
    { returnDocument: "before" },
  );
  if (before) return { previous: before.next_at };
  const current = await client.feastSlotsCollection.findOne({ guildId, tier });
  return { nextAt: current?.next_at || now };
}

const returnSlot = (client: Client, guildId: string, tier: string, previous: Date) =>
  client.feastSlotsCollection.updateOne({ guildId, tier }, { $set: { next_at: previous } });

const busy = (tier: Tier, nextAt: Date, hint = "可以改開別檔，不同檔不互相影響。") =>
  fail(
    `${tier.name}剛開過一桌`,
    `同一檔要隔 ${cfg.sameTierGapHours} 小時，下一桌 <t:${Math.floor(nextAt.getTime() / 1000)}:R> 可以開。`,
    hint,
  );

/** 開席。post 負責把公告貼出去並回傳訊息 id；貼不出去就全額退款。 */
export async function open(
  client: Client,
  actor: Actor,
  { tierId, tableName, channelId }: { tierId: string; tableName?: string; channelId: string },
  post: (doc: FeastDoc) => Promise<string>,
): Promise<{ ok: true; doc: FeastDoc } | Fail> {
  const tier = tierOf(tierId);
  if (!tier) return fail("找不到這種宴席", "菜單可能換過了。", "用 /活動 請客 重新打開。");
  const slot = await takeSlot(client, actor.guildId, tier.id);
  if ("nextAt" in slot) return busy(tier, slot.nextAt);

  const now = Date.now();
  const doc: FeastDoc = {
    feast_id: new ObjectId().toString(),
    guildId: actor.guildId,
    channelId,
    tier: tier.id,
    table_name: (tier.customName && tableName && cleanTableName(tableName)) || null,
    sponsors: [{ userId: actor.userId, amount: tier.price }],
    seats: [],
    served: {},
    status: "opening",
    created_at: new Date(now),
    closes_at: new Date(now + cfg.durationMinutes * 60 * 1000),
  };
  try {
    // 先有桌子才扣款：中途重啟的話，recoverStuck 靠這筆退款
    await client.feastsCollection.insertOne({ ...doc });
    const unpaid = await charge(client, actor, tier.price, payKey(doc.feast_id));
    if (unpaid) {
      await cancelOpening(client, doc, slot.previous);
      return unpaid;
    }
    doc.messageId = await post({ ...doc, status: "open" });
    doc.status = "open";
    await client.feastsCollection.updateOne(
      { feast_id: doc.feast_id },
      { $set: { messageId: doc.messageId, status: "open" } },
    );
  } catch (e) {
    logger.error(`[FEAST] ${doc.feast_id} 開席失敗，退款：${errStack(e)}`);
    await cancelOpening(client, doc, slot.previous);
    return fail("沒辦法在這裡開席", "公告貼不出去，逼幣已經退給你。", "換一個逼逼能發言的頻道再開。");
  }
  if (tier.hostTitle) await grantTitle(client, actor.guildId, actor.userId, tier.hostTitle);
  return { ok: true, doc };
}

async function cancelOpening(client: Client, doc: FeastDoc, previous: Date) {
  const [host] = doc.sponsors;
  await refundIfPaid(client, { userId: host.userId, guildId: doc.guildId }, host.amount, payKey(doc.feast_id));
  await returnSlot(client, doc.guildId, doc.tier, previous);
  await client.feastsCollection.deleteOne({ feast_id: doc.feast_id });
}

const grantTitle = (client: Client, guildId: string, userId: string, title: { id: string; days: number }) =>
  gameTitleService
    .grant(client, {
      userId,
      guildId,
      titleId: title.id,
      announce: false,
      expiresAt: Date.now() + title.days * DAY_MS,
      source: "feast",
    })
    .catch((e) => logger.error(`[FEAST] 稱號 ${title.id} → ${userId} 失敗：${e}`));

/** 回傳有沒有真的拿到（藥水滿了就拿不到） */
async function deliver(client: Client, guildId: string, { userId, username }: FeastSeat, dish: Dish): Promise<boolean> {
  if (dish.xp) await grantXp(client, { userId, guildId, username, amount: dish.xp, source: "feast" });
  if (dish.potion) {
    await getMiningProfile(client, userId, guildId);
    const max = getItem("mining_hp_potion_small")?.payload?.maxStack || 99;
    const given = await client.miningProfilesCollection.updateOne(
      { userId, guildId, hp_potion_small: { $lte: max - dish.potion } },
      { $inc: { hp_potion_small: dish.potion } },
    );
    if (!given.modifiedCount) return false;
  }
  if (dish.title) await grantTitle(client, guildId, userId, dish.title);
  return true;
}

export interface Serving {
  dish: Dish;
  /** 這次輪到的人 */
  userIds: string[];
  /** 其中持有滿了沒拿到的人 */
  missed: string[];
  /** 這道菜剛解鎖，由這次負責公告 */
  first: boolean;
}

/** 把已經解鎖、還沒端到的菜端給每個在座的人。先記再發，中斷了寧可漏發也不重複發。 */
export async function serve(client: Client, feastId: string): Promise<{ doc: FeastDoc; servings: Serving[] } | null> {
  const doc = await client.feastsCollection.findOne({ feast_id: feastId });
  if (!doc) return null;
  const servings: Serving[] = [];
  for (const dish of unlockedDishes(doc)) {
    const field = `served.${dish.id}` as `served.${string}`;
    const got = new Set(doc.served[dish.id] || []);
    const first = await client.feastsCollection.updateOne(
      { feast_id: feastId, announced: { $ne: dish.id } },
      { $push: { announced: dish.id } },
    );
    const userIds: string[] = [];
    const missed: string[] = [];
    for (const seat of doc.seats) {
      const { userId } = seat;
      if (got.has(userId)) continue;
      const marked = await client.feastsCollection.updateOne(
        { feast_id: feastId, [field]: { $ne: userId } },
        { $push: { [field]: userId } as never },
      );
      if (!marked.modifiedCount) continue;
      userIds.push(userId);
      const given = await deliver(client, doc.guildId, seat, dish).catch((e) => {
        logger.error(`[FEAST] ${feastId} ${dish.id} → ${userId} 沒發成：${errStack(e)}`);
        return false;
      });
      if (!given) missed.push(userId);
    }
    if (userIds.length || first.modifiedCount) {
      servings.push({ dish, userIds, missed, first: first.modifiedCount > 0 });
    }
  }
  return { doc, servings };
}

const gone = () => fail("這桌已經散席", "宴席只開兩小時。", "用 /活動 請客 看還有哪幾桌，或自己開一桌。");
const openFilter = (feastId: string) => ({ feast_id: feastId, status: "open" as const, closes_at: { $gt: new Date() } });

export async function sit(
  client: Client,
  actor: Actor,
  feastId: string,
): Promise<{ ok: true; doc: FeastDoc; servings: Serving[] } | Fail> {
  const tenure = checkServerTenure(actor.member);
  if (!tenure.ok) {
    const when = "eligibleEpoch" in tenure ? `你在 <t:${tenure.eligibleEpoch}:R> 滿。` : "目前查不到你的加入時間。";
    return fail("還不能入座", `加入伺服器滿 ${tenure.minDays} 天才能入座，${when}`, "先聊天認識大家，下一桌再來。");
  }
  const doc = await client.feastsCollection.findOne(openFilter(feastId));
  if (!doc || doc.guildId !== actor.guildId) return gone();
  if (doc.seats.some((s) => s.userId === actor.userId)) {
    const next = dishesOf(tierOf(doc.tier)!).find((d) => doc.seats.length < d.need);
    return fail(
      "你已經坐在這桌了",
      next ? `目前 ${doc.seats.length} 人，再 ${next.need - doc.seats.length} 人就上「${next.label}」。` : "菜都上完了，慢慢吃。",
      "上菜時會自動發給在座的每個人。",
    );
  }
  const day = taipeiDay();
  const today = await client.feastsCollection.countDocuments({
    guildId: actor.guildId,
    seats: { $elemMatch: { userId: actor.userId, day } },
  });
  if (today >= cfg.dailySeats) {
    return fail("今天吃飽了", `每人每天最多入座 ${cfg.dailySeats} 次，你已經坐了 ${today} 次。`, "明天再來。");
  }
  const cap = tierOf(doc.tier)!.seats;
  const seated = await client.feastsCollection.updateOne(
    {
      ...openFilter(feastId),
      // 檔次一起比對，剛好有人加菜就重算座位
      tier: doc.tier,
      "seats.userId": { $ne: actor.userId },
      ...(cap ? { [`seats.${cap - 1}`]: { $exists: false } } : {}),
    },
    { $push: { seats: { userId: actor.userId, username: actor.username, day } } },
  );
  if (!seated.modifiedCount) {
    const latest = await client.feastsCollection.findOne(openFilter(feastId));
    if (!latest) return gone();
    if (latest.tier !== doc.tier) return sit(client, actor, feastId);
    const canUpgrade = upgradeOf(latest);
    return fail(
      "這桌坐滿了",
      `${cap} 個位子都有人了。`,
      canUpgrade ? `有人加菜升級成${canUpgrade.tier.name}就會多出位子。` : "等下一桌，或用 /活動 請客 自己開。",
    );
  }
  const served = await serve(client, feastId);
  return { ok: true, doc: served!.doc, servings: served!.servings };
}

export async function getOpen(client: Client, guildId: string, feastId: string): Promise<FeastDoc | null> {
  return client.feastsCollection.findOne({ ...openFilter(feastId), guildId });
}

const UPGRADE_HINT = "加菜要等檔期空出來，直接入座也能吃。";

/** 現在能不能加菜。確認頁先看一次，付款時再看一次。 */
export async function checkUpgrade(
  client: Client,
  guildId: string,
  feastId: string,
): Promise<{ ok: true; doc: FeastDoc; target: { tier: Tier; cost: number } } | Fail> {
  const doc = await getOpen(client, guildId, feastId);
  if (!doc) return gone();
  const target = upgradeOf(doc);
  if (!target) return fail("已經有人加過菜了", `這桌現在是${tierOf(doc.tier)!.name}，不能再升級。`, "直接入座吃就好。");
  if (doc.upgrading) return fail("有人正在加菜", "他付完錢這桌就升級了。", "等幾秒再看看。");
  const slot = await client.feastSlotsCollection.findOne({ guildId, tier: target.tier.id });
  if (slot && slot.next_at.getTime() > Date.now()) return busy(target.tier, slot.next_at, UPGRADE_HINT);
  return { ok: true, doc, target };
}

/** 補差價把桌子升級，兩個人的名字一起掛在桌上 */
export async function upgrade(
  client: Client,
  actor: Actor,
  feastId: string,
): Promise<{ ok: true; doc: FeastDoc; servings: Serving[] } | Fail> {
  const checked = await checkUpgrade(client, actor.guildId, feastId);
  if (!checked.ok) return checked;
  const { doc, target } = checked;
  const slot = await takeSlot(client, actor.guildId, target.tier.id);
  if ("nextAt" in slot) return busy(target.tier, slot.nextAt, UPGRADE_HINT);

  const upgrading = {
    userId: actor.userId,
    amount: target.cost,
    tier: target.tier.id,
    key: payKey(new ObjectId().toString()),
    at: new Date(),
  };
  const late = fail("晚了一步", "這桌剛剛散席或已經有人加菜，你沒有花到錢。", "用 /活動 請客 自己開一桌。");
  const claimed = await client.feastsCollection.updateOne(
    { ...openFilter(feastId), tier: doc.tier, upgrading: { $exists: false } },
    { $set: { upgrading } },
  );
  if (!claimed.modifiedCount) {
    await returnSlot(client, actor.guildId, target.tier.id, slot.previous);
    return late;
  }
  let problem: Fail | null;
  try {
    problem = await charge(client, actor, target.cost, upgrading.key);
    if (!problem) {
      const upgraded = await client.feastsCollection.updateOne(
        { ...openFilter(feastId), "upgrading.key": upgrading.key },
        {
          $set: { tier: target.tier.id },
          $push: { sponsors: { userId: actor.userId, amount: target.cost } },
          $unset: { upgrading: "" },
        },
      );
      if (!upgraded.modifiedCount) problem = late;
    }
  } catch (e) {
    logger.error(`[FEAST] ${feastId} 加菜失敗，退款：${errStack(e)}`);
    problem = fail("加菜沒有成功", "剛剛那一步出錯了，扣掉的逼幣會退給你。", "等一下再試一次。");
  }
  if (problem) {
    await cancelUpgrade(client, { ...doc, upgrading }, slot.previous);
    return problem;
  }
  const served = await serve(client, feastId);
  return { ok: true, doc: served!.doc, servings: served!.servings };
}

async function cancelUpgrade(client: Client, doc: FeastDoc, previous: Date) {
  const { userId, amount, tier, key } = doc.upgrading!;
  // 寫入成功但回應遺失時桌子其實升級了，記號已經不在，不能退
  const pending = await client.feastsCollection.findOne({ feast_id: doc.feast_id, "upgrading.key": key });
  if (!pending) return;
  await refundIfPaid(client, { userId, guildId: doc.guildId }, amount, key);
  await returnSlot(client, doc.guildId, tier, previous);
  await client.feastsCollection.updateOne({ feast_id: doc.feast_id, "upgrading.key": key }, { $unset: { upgrading: "" } });
}

const STUCK_MS = 5 * 60 * 1000;

/** 開席或加菜付款到一半機器人重啟：退錢、還檔期 */
export async function recoverStuck(client: Client): Promise<number> {
  const before = new Date(Date.now() - STUCK_MS);
  const opening = await client.feastsCollection.find({ status: "opening", created_at: { $lt: before } }).toArray();
  for (const doc of opening) await cancelOpening(client, doc, new Date(0));
  const upgrading = await client.feastsCollection.find({ "upgrading.at": { $lt: before } }).toArray();
  for (const doc of upgrading) await cancelUpgrade(client, doc, new Date(0));
  if (opening.length || upgrading.length) {
    logger.warn(`[FEAST] 退掉中斷的開席 ${opening.length} 桌、加菜 ${upgrading.length} 筆`);
  }
  return opening.length + upgrading.length;
}

export interface Overview {
  open: FeastDoc[];
  board: { userId: string; amount: number }[];
  /** 檔次 id → 還要等到什麼時候 */
  busyUntil: Record<string, number>;
  balance: number;
}

export async function getOverview(client: Client, actor: Actor): Promise<Overview> {
  const { guildId } = actor;
  const now = new Date();
  const weekStart = DateTime.now().setZone(TZ).startOf("week").toJSDate();
  const [openDocs, board, slots, balance] = await Promise.all([
    client.feastsCollection.find({ guildId, status: "open", closes_at: { $gt: now } }).sort({ created_at: 1 }).limit(5).toArray(),
    client.feastsCollection
      .aggregate<{ _id: string; amount: number }>([
        { $match: { guildId, status: { $ne: "opening" }, created_at: { $gte: weekStart } } },
        { $unwind: "$sponsors" },
        { $group: { _id: "$sponsors.userId", amount: { $sum: "$sponsors.amount" } } },
        { $sort: { amount: -1, _id: 1 } },
        { $limit: cfg.boardSize },
      ])
      .toArray(),
    client.feastSlotsCollection.find({ guildId, next_at: { $gt: now } }).toArray(),
    balanceOf(client, actor),
  ]);
  return {
    open: openDocs,
    board: board.map((b) => ({ userId: b._id, amount: b.amount })),
    busyUntil: Object.fromEntries(slots.map((s) => [s.tier, s.next_at.getTime()])),
    balance,
  };
}

/** 收掉到時間的桌子；收之前補端一次菜，接住入座後中斷的那幾份 */
export async function closeDue(client: Client): Promise<FeastDoc[]> {
  const due = await client.feastsCollection.find({ status: "open", closes_at: { $lte: new Date() } }).limit(30).toArray();
  const closed: FeastDoc[] = [];
  for (const { feast_id } of due) {
    await serve(client, feast_id);
    const doc = await client.feastsCollection.findOneAndUpdate(
      { feast_id, status: "open" },
      { $set: { status: "closed" } },
      { returnDocument: "after" },
    );
    if (doc) closed.push(doc);
  }
  return closed;
}
