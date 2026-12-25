import type { Client } from "discord.js";
import { festival } from "../../config";
import type { LanternRiddleDoc, LanternStatus } from "../../types/db";
import { errCode } from "../../utils/errorInfo";
import { withUserLock } from "../../utils/userLock";
import * as clock from "./clock";
import * as rules from "./lanternRules";

const cfg = festival.lantern;

export const season = () => clock.seasonId(cfg.season);

export type HangResult =
  | { ok: true; lantern: LanternRiddleDoc }
  | { ok: false; reason: "closed" | "limit" | "no_answer" | "leaks_answer" | "link"; limit?: number };

export type GuessResult =
  | { ok: true; correct: boolean; left: number; lantern: LanternRiddleDoc }
  | { ok: false; reason: "gone" | "own" | "solved" | "no_tries" };

const lanternKey = (guildId: string, no: number) => ({ guildId, season: season(), no });

export function getLantern(client: Client, guildId: string, no: number): Promise<LanternRiddleDoc | null> {
  return client.lanternRiddlesCollection.findOne(lanternKey(guildId, no));
}

/** 還沒到期的燈謎，快到期的排前面 */
export function openLanterns(client: Client, guildId: string): Promise<LanternRiddleDoc[]> {
  return client.lanternRiddlesCollection
    .find({ guildId, season: season(), status: "open", closesAt: { $gt: new Date(clock.now()) } })
    .sort({ closesAt: 1, no: 1 })
    .toArray();
}

export function allLanterns(client: Client, guildId: string): Promise<LanternRiddleDoc[]> {
  return client.lanternRiddlesCollection.find({ guildId, season: season() }).sort({ no: 1 }).toArray();
}

async function insert(
  client: Client,
  guildId: string,
  authorId: string | null,
  question: string,
  answers: string[],
): Promise<LanternRiddleDoc> {
  const ms = clock.now();
  // 編號連號且唯一；兩個人同時掛會撞號，撞到就往下一號
  for (;;) {
    const last = await client.lanternRiddlesCollection
      .find({ guildId, season: season() })
      .sort({ no: -1 })
      .limit(1)
      .next();
    const doc: LanternRiddleDoc = {
      ...lanternKey(guildId, (last?.no ?? 0) + 1),
      authorId,
      question,
      answers,
      guesses: {},
      solvedBy: [],
      reportedBy: [],
      status: "open",
      messageId: null,
      opensAt: new Date(ms),
      closesAt: new Date(rules.closesAt(ms)),
    };
    try {
      await client.lanternRiddlesCollection.insertOne(doc);
      return doc;
    } catch (e) {
      if (errCode(e) !== 11000) throw e;
    }
  }
}

/** 被下架的也算在額度內，免得一直重掛 */
export function hungCount(client: Client, guildId: string, userId: string): Promise<number> {
  return client.lanternRiddlesCollection.countDocuments({ guildId, season: season(), authorId: userId });
}

export function hang(
  client: Client,
  { guildId, userId, question, answer }: { guildId: string; userId: string; question: string; answer: string },
): Promise<HangResult> {
  return withUserLock(`lantern:${guildId}:${userId}`, async () => {
    const ms = clock.now();
    if (!rules.canHang(ms)) return { ok: false, reason: "closed" };
    const answers = rules.parseAnswers(answer);
    if (answers.length === 0 || !question.trim()) return { ok: false, reason: "no_answer" };
    if (rules.hasLink(question) || rules.hasLink(answer)) return { ok: false, reason: "link" };
    const asked = rules.normalizeAnswer(question);
    if (answers.some((a) => rules.normalizeAnswer(a).length > 1 && asked.includes(rules.normalizeAnswer(a)))) {
      return { ok: false, reason: "leaks_answer" };
    }
    const limit = rules.hangLimit(ms);
    if ((await hungCount(client, guildId, userId)) >= limit) return { ok: false, reason: "limit", limit };
    return { ok: true, lantern: await insert(client, guildId, userId, question.trim(), answers) };
  });
}

/** 開著的燈謎太少時，系統補一盞還沒用過的 */
export async function hangSystem(client: Client, guildId: string): Promise<LanternRiddleDoc | null> {
  const used = new Set((await allLanterns(client, guildId)).map((l) => l.question));
  const next = cfg.systemRiddles.find((r) => !used.has(r.question));
  return next ? insert(client, guildId, null, next.question, next.answers) : null;
}

export function setMessage(client: Client, lantern: LanternRiddleDoc, messageId: string) {
  return client.lanternRiddlesCollection.updateOne(lanternKey(lantern.guildId, lantern.no), { $set: { messageId } });
}

export const isLive = (lantern: LanternRiddleDoc) =>
  lantern.status === "open" && lantern.closesAt.getTime() > clock.now();

export function guess(
  client: Client,
  { guildId, userId, no, answer }: { guildId: string; userId: string; no: number; answer: string },
): Promise<GuessResult> {
  return withUserLock(`lantern:${guildId}:${userId}`, async () => {
    const lantern = await getLantern(client, guildId, no);
    if (!lantern || !isLive(lantern)) return { ok: false, reason: "gone" };
    if (lantern.authorId === userId) return { ok: false, reason: "own" };
    if (lantern.solvedBy.includes(userId)) return { ok: false, reason: "solved" };
    const used = lantern.guesses[userId] ?? 0;
    if (used >= cfg.maxGuesses) return { ok: false, reason: "no_tries" };

    const correct = rules.isCorrect(answer, lantern.answers);
    const after = await client.lanternRiddlesCollection.findOneAndUpdate(
      { ...lanternKey(guildId, no), status: "open" },
      { $inc: { [`guesses.${userId}`]: 1 }, ...(correct ? { $addToSet: { solvedBy: userId } } : {}) },
      { returnDocument: "after" },
    );
    if (!after) return { ok: false, reason: "gone" };
    return { ok: true, correct, left: cfg.maxGuesses - used - 1, lantern: after };
  });
}

export async function setStatus(
  client: Client,
  lantern: LanternRiddleDoc,
  status: LanternStatus,
): Promise<LanternRiddleDoc | null> {
  return client.lanternRiddlesCollection.findOneAndUpdate(
    { ...lanternKey(lantern.guildId, lantern.no), status: "open" },
    { $set: { status } },
    { returnDocument: "after" },
  );
}

/** 下架。公布過答案的也能下架，之後就不計分 */
export function remove(client: Client, lantern: LanternRiddleDoc): Promise<LanternRiddleDoc | null> {
  return client.lanternRiddlesCollection.findOneAndUpdate(
    { ...lanternKey(lantern.guildId, lantern.no), status: { $ne: "removed" } },
    { $set: { status: "removed" } },
    { returnDocument: "after" },
  );
}

/** 恢復被下架的燈謎。已經過期的會在下一輪排程公布答案 */
export function restore(client: Client, lantern: LanternRiddleDoc): Promise<LanternRiddleDoc | null> {
  return client.lanternRiddlesCollection.findOneAndUpdate(
    { ...lanternKey(lantern.guildId, lantern.no), status: "removed" },
    { $set: { status: "open", reportedBy: [], reviewed: true } },
    { returnDocument: "after" },
  );
}

/** 檢舉。滿門檻就先下架，回傳下架後的燈謎 */
export async function report(
  client: Client,
  guildId: string,
  no: number,
  userId: string,
): Promise<{ removed: LanternRiddleDoc | null }> {
  const after = await client.lanternRiddlesCollection.findOneAndUpdate(
    { ...lanternKey(guildId, no), status: "open" },
    { $addToSet: { reportedBy: userId } },
    { returnDocument: "after" },
  );
  if (!after || after.reviewed || after.reportedBy.length < cfg.reportsToHide) return { removed: null };
  return { removed: await setStatus(client, after, "removed") };
}

export function dueLanterns(client: Client, guildId: string): Promise<LanternRiddleDoc[]> {
  return client.lanternRiddlesCollection
    .find({ guildId, season: season(), status: "open", closesAt: { $lte: new Date(clock.now()) } })
    .sort({ no: 1 })
    .toArray();
}
