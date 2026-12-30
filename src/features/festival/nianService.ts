import type { Client } from "discord.js";
import type { Filter, UpdateFilter } from "mongodb";
import { festival } from "../../config";
import type { MiningProfileDoc, NianActionDoc, NianNightDoc, NianNightResult } from "../../types/db";
import { errCode } from "../../utils/errorInfo";
import { withUserLock } from "../../utils/userLock";
import * as clock from "./clock";
import * as rules from "./nianRules";

const cfg = festival.nian;

export const season = () => clock.seasonId(cfg.season);

export type FailReason =
  | "closed"
  | "stale"
  | "locked"
  | "not_joined"
  | "committed"
  | "max_extra"
  | "no_material"
  | "checked"
  | "no_check"
  | "final_watch"
  | "need_aim"
  | "settling";

export type ActResult =
  | { ok: true; action: NianActionDoc }
  | { ok: false; reason: FailReason; need?: number; have?: number; materialKey?: string };

export const currentNight = () => rules.nightAt(clock.now())?.night ?? null;

export const materialDef = (key: string) => cfg.materials.find((m) => m.key === key);

export async function settledNights(client: Client, guildId: string): Promise<NianNightDoc[]> {
  return client.nianNightsCollection
    .find({ guildId, season: season(), settled: true })
    .sort({ night: 1 })
    .toArray();
}

const resultsOf = (nights: readonly NianNightDoc[]) =>
  nights.flatMap((n) => (n.result ? [{ night: n.night, result: n.result }] : []));

export function granaryOf(nights: readonly NianNightDoc[]): number {
  return resultsOf(nights).at(-1)?.result.granaryAfter ?? cfg.granaryMax;
}

/** 取得當晚資料，還沒有就開一筆。血量要看前幾晚，所以前一晚還沒結算完就先不開，回傳 null */
export async function ensureNight(client: Client, guildId: string, night: number): Promise<NianNightDoc | null> {
  const key = { guildId, season: season(), night };
  const existing = await client.nianNightsCollection.findOne(key);
  if (existing) return existing;
  const pending = await client.nianNightsCollection.findOne({
    guildId,
    season: key.season,
    night: { $lt: night },
    settled: false,
  });
  if (pending) return null;

  const previous = resultsOf(await settledNights(client, guildId)).map((r) => r.result);
  const answer = rules.rollAnswer(night);
  const doc: NianNightDoc = {
    ...key,
    answer,
    gateHp: rules.splitHp(answer, rules.totalHp(night, previous)),
    deck: rules.buildDeck(night, answer),
    settled: false,
    createdAt: new Date(),
  };
  try {
    await client.nianNightsCollection.insertOne(doc);
    return doc;
  } catch (e) {
    if (errCode(e) !== 11000) throw e;
    return client.nianNightsCollection.findOne(key);
  }
}

export async function getActions(client: Client, guildId: string, night: number): Promise<NianActionDoc[]> {
  return client.nianActionsCollection.find({ guildId, season: season(), night }).toArray();
}

export async function getAction(
  client: Client,
  guildId: string,
  night: number,
  userId: string,
): Promise<NianActionDoc | null> {
  return client.nianActionsCollection.findOne({ guildId, season: season(), night, userId });
}

/** 參加今晚：從同一疊線索裡隨機抽一條。重複按只會拿回原本那條；前一晚還在結算時回傳 null */
export async function join(
  client: Client,
  guildId: string,
  night: number,
  userId: string,
): Promise<NianActionDoc | null> {
  const existing = await getAction(client, guildId, night, userId);
  if (existing) return existing;
  const doc = await ensureNight(client, guildId, night);
  if (!doc) return null;
  const { deck } = doc;
  const at = new Date();
  const action: NianActionDoc = {
    guildId,
    season: season(),
    night,
    userId,
    clue: deck[Math.floor(Math.random() * deck.length)],
    choice: null,
    aim: null,
    extra: 0,
    checked: null,
    sharedAt: null,
    createdAt: at,
    updatedAt: at,
  };
  try {
    await client.nianActionsCollection.insertOne(action);
    return action;
  } catch (e) {
    if (errCode(e) !== 11000) throw e;
    return getAction(client, guildId, night, userId);
  }
}

interface Actor {
  guildId: string;
  userId: string;
  night: number;
}

/** 所有改動都走這裡：確認還是同一晚、沒封盤、有參加，並讓同一人的操作排隊 */
function act(
  client: Client,
  actor: Actor,
  task: (action: NianActionDoc) => Promise<ActResult>,
): Promise<ActResult> {
  const { guildId, userId, night } = actor;
  return withUserLock(`nian:${guildId}:${userId}`, async () => {
    const ms = clock.now();
    const window = rules.nightAt(ms);
    if (!window) return { ok: false, reason: "closed" };
    if (window.night !== night) return { ok: false, reason: "stale" };
    if (ms >= window.lockMs) return { ok: false, reason: "locked" };
    const action = await getAction(client, guildId, night, userId);
    if (!action) return { ok: false, reason: "not_joined" };
    return task(action);
  });
}

async function save(
  client: Client,
  action: NianActionDoc,
  update: Partial<NianActionDoc>,
): Promise<ActResult> {
  const { guildId, season: s, night, userId } = action;
  const set = { ...update, updatedAt: new Date() };
  await client.nianActionsCollection.updateOne({ guildId, season: s, night, userId }, { $set: set });
  return { ok: true, action: { ...action, ...set } };
}

async function takeMaterial(client: Client, actor: Actor, materialKey: string): Promise<ActResult | null> {
  const material = materialDef(materialKey);
  if (!material) return { ok: false, reason: "no_material" };
  const { field, qty } = material;
  const owner = { userId: actor.userId, guildId: actor.guildId };
  // 欄位名來自設定檔的點記法，型別上只能轉一次
  const res = await client.miningProfilesCollection.updateOne(
    { ...owner, [field]: { $gte: qty } } as Filter<MiningProfileDoc>,
    { $inc: { [field]: -qty }, $set: { updatedAt: new Date() } } as UpdateFilter<MiningProfileDoc>,
  );
  if (res.modifiedCount > 0) return null;
  const have = await ownedMaterial(client, actor, materialKey);
  return { ok: false, reason: "no_material", need: qty, have, materialKey };
}

export async function ownedMaterial(
  client: Client,
  actor: Pick<Actor, "guildId" | "userId">,
  materialKey: string,
): Promise<number> {
  const material = materialDef(materialKey);
  if (!material) return 0;
  const [bag, key] = material.field.split(".") as ["backpack" | "veggie_bag", string];
  const profile = await client.miningProfilesCollection.findOne(
    { userId: actor.userId, guildId: actor.guildId },
    { projection: { [material.field]: 1 } },
  );
  const items: Record<string, number> | undefined = profile?.[bag];
  return items?.[key] ?? 0;
}

export function setAim(client: Client, actor: Actor, gate: string, item: string): Promise<ActResult> {
  return act(client, actor, (action) => save(client, action, { choice: "attack", aim: { gate, item } }));
}

export function setSupport(client: Client, actor: Actor, choice: "watch" | "repair"): Promise<ActResult> {
  return act(client, actor, async (action) => {
    // 花過材料的份數只對出手有用，改行會白白丟掉
    if (action.extra > 0) return { ok: false, reason: "committed" };
    if (choice === "watch" && rules.isFinalNight(actor.night)) return { ok: false, reason: "final_watch" };
    return save(client, action, { choice, aim: null });
  });
}

export function addThrow(client: Client, actor: Actor, materialKey: string): Promise<ActResult> {
  return act(client, actor, async (action) => {
    if (action.choice !== "attack" || !action.aim) return { ok: false, reason: "need_aim" };
    if (action.extra >= cfg.extraThrows) return { ok: false, reason: "max_extra" };
    const failed = await takeMaterial(client, actor, materialKey);
    if (failed) return failed;
    return save(client, action, { extra: action.extra + 1 });
  });
}

/** 查驗用手上最夠付的那種材料；面板要先讓玩家知道會花什麼 */
export async function checkMaterial(client: Client, actor: Pick<Actor, "guildId" | "userId">) {
  const owned = await Promise.all(
    cfg.materials.map(async (material) => ({
      material,
      spare: (await ownedMaterial(client, actor, material.key)) / material.qty,
    })),
  );
  return owned.reduce((a, b) => (b.spare > a.spare ? b : a)).material;
}

/** 查驗一句線索是真是假，每晚一次 */
export function check(client: Client, actor: Actor, statement: string): Promise<ActResult> {
  return act(client, actor, async (action) => {
    if (actor.night < cfg.fakeFromNight) return { ok: false, reason: "no_check" };
    if (action.checked) return { ok: false, reason: "checked" };
    const night = await ensureNight(client, actor.guildId, actor.night);
    if (!night) return { ok: false, reason: "settling" };
    const { key } = await checkMaterial(client, actor);
    const failed = await takeMaterial(client, actor, key);
    if (failed) return failed;
    return save(client, action, {
      checked: { statement, truth: rules.isTrue(statement, night.answer), materialKey: key },
    });
  });
}

/** 標記已公開分享；回傳 false 代表今晚已經分享過 */
export async function markShared(client: Client, actor: Actor): Promise<boolean> {
  const res = await client.nianActionsCollection.updateOne(
    { guildId: actor.guildId, season: season(), night: actor.night, userId: actor.userId, sharedAt: null },
    { $set: { sharedAt: new Date() } },
  );
  return res.modifiedCount > 0;
}

/** 沒有人抽到的線索，21:00 貼到頻道 */
export async function undrawnClues(client: Client, guildId: string, night: number): Promise<string[]> {
  const doc = await ensureNight(client, guildId, night);
  if (!doc) return [];
  const drawn = new Set((await getActions(client, guildId, night)).map((a) => a.clue));
  return doc.deck.filter((s) => !drawn.has(s));
}

/** 結算一晚。先搶到 settled 旗標的那次才算數，所以重啟或重入不會算兩次 */
export async function settle(
  client: Client,
  night: NianNightDoc,
): Promise<{ night: NianNightDoc; result: NianNightResult } | null> {
  const { guildId } = night;
  const granary = granaryOf(await settledNights(client, guildId));
  const result = rules.resolveNight(night, await getActions(client, guildId, night.night), granary);
  const claimed = await client.nianNightsCollection.updateOne(
    { guildId, season: night.season, night: night.night, settled: false },
    { $set: { settled: true, settledAt: new Date(), result } },
  );
  return claimed.modifiedCount > 0 ? { night, result } : null;
}

export interface SeasonSummary {
  nights: { night: number; result: NianNightResult }[];
  wins: number;
  shares: number;
  /** 出力滿門檻的玩家，還沒檢查領獎資格 */
  guardians: string[];
}

export async function summarize(client: Client, guildId: string): Promise<SeasonSummary> {
  const nights = resultsOf(await settledNights(client, guildId));
  const rows = await client.nianActionsCollection
    .aggregate<{ _id: string; nights: number }>([
      { $match: { guildId, season: season(), choice: { $ne: null } } },
      { $group: { _id: "$userId", nights: { $sum: 1 } } },
      { $match: { nights: { $gte: cfg.rewards.minNights } } },
      { $sort: { nights: -1, _id: 1 } },
    ])
    .toArray();
  return {
    nights,
    wins: nights.filter((n) => n.result.held).length,
    shares: rules.chestShares(nights),
    guardians: rows.map((r) => r._id),
  };
}
