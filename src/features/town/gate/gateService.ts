// 鎮口怪事的流程：開場 → 收選擇 → 時間到結算發獎。
import type { Client } from "discord.js";
import { ObjectId } from "mongodb";
import type { GateEventDoc } from "../../../types/db";
import { withUserLock } from "../../../utils/userLock";
import * as gameTitleService from "../../gameTitles/gameTitleService";
import * as apService from "../apService";
import { DAY_MS, hasPlayed, playedWithin } from "../playHistory";
import { cfg, isQuiet, openingSlot, pickScene, settleScene, type Choice } from "./gateRules";
import grantCoins = require("../../economy/grantCoins");
import logger = require("../../../utils/logger");

export const choicesOf = (doc: GateEventDoc): Choice[] => Object.entries(doc.choices);

/** 到了開場時間就建立一場；上次建立了卻沒發出訊息的，回傳同一場讓呼叫端補發。不該開回傳 null。 */
export async function open(client: Client, guildId: string, channelId: string, now = Date.now()): Promise<GateEventDoc | null> {
  if (!openingSlot(now, false)) return null;
  const recent = await client.gateEventsCollection.find({ guildId }).sort({ created_at: -1 }).limit(20).toArray();
  const slot = openingSlot(now, isQuiet(recent.filter((e) => e.status === "done" && e.messageId)));
  if (!slot) return null;
  const today = recent.find((e) => e.day === slot.day);
  if (today) return today.status === "open" && !today.messageId ? today : null;
  const doc: GateEventDoc = {
    event_id: new ObjectId().toString(),
    guildId,
    day: slot.day,
    channelId,
    messageId: null,
    scene: pickScene(recent, now),
    status: "open",
    choices: {},
    created_at: new Date(now),
    closes_at: slot.closesAt,
    settled_at: null,
  };
  await client.gateEventsCollection.insertOne({ ...doc });
  return doc;
}

export const attachMessage = (client: Client, eventId: string, messageId: string) =>
  client.gateEventsCollection.updateOne({ event_id: eventId }, { $set: { messageId } });

/** 訊息發不出去就當這場沒開過，寬限時間內下一輪會重試 */
export const discard = (client: Client, eventId: string) => client.gateEventsCollection.deleteOne({ event_id: eventId });

export const find = (client: Client, eventId: string) => client.gateEventsCollection.findOne({ event_id: eventId });

/** 記下或更改選擇；已經截止回傳 null */
export async function choose(
  client: Client,
  eventId: string,
  userId: string,
  value: number,
): Promise<{ doc: GateEventDoc; first: boolean } | null> {
  const before = await client.gateEventsCollection.findOneAndUpdate(
    { event_id: eventId, status: "open", closes_at: { $gt: new Date() } },
    { $set: { [`choices.${userId}`]: value } },
    { returnDocument: "before" },
  );
  if (!before) return null;
  return { doc: { ...before, choices: { ...before.choices, [userId]: value } }, first: before.choices[userId] === undefined };
}

/** 平常沒在玩、但確實是這裡的人：入伺夠久且最近有說話，或以前玩過 */
async function isNewFace(client: Client, guildId: string, userId: string): Promise<boolean> {
  const rule = cfg().newFace;
  if (await playedWithin(client, userId, guildId, rule.awayDays)) return false;
  const profile = await client.townProfilesCollection.findOne({ userId, guildId }, { projection: { gate_new_face_count: 1 } });
  if ((profile?.gate_new_face_count || 0) >= rule.maxTimes) return false;
  if (await hasPlayed(client, userId, guildId)) return true;
  const member = await client.guilds.cache.get(guildId)?.members.fetch(userId).catch(() => null);
  if (!member?.joinedTimestamp || member.joinedTimestamp > Date.now() - rule.memberDays * DAY_MS) return false;
  const since = apService.todayKey(Date.now() - rule.awayDays * DAY_MS);
  const days = await client.messageStatsCollection.distinct("date", { userId, guildId, date: { $gte: since } });
  return days.length >= rule.chatDays;
}

async function payOut(client: Client, doc: GateEventDoc, newFaces: string[]): Promise<void> {
  const { guildId, event_id } = doc;
  const count = newFaces.length ? cfg().newFace.countMult : 1;
  for (const { userId, amount } of doc.payouts!) {
    try {
      await grantCoins(client, {
        userId,
        guildId,
        amount,
        source: "gate_event",
        onceKey: `gate:${event_id}`,
        meta: { scene: doc.scene },
      });
      await apService.getOrCreateTownProfile(client, userId, guildId);
      await client.townProfilesCollection.updateOne(
        { userId, guildId, gate_last: { $ne: event_id } },
        { $set: { gate_last: event_id }, $inc: { gate_count: count, gate_new_face_count: newFaces.includes(userId) ? 1 : 0 } },
      );
      const profile = await client.townProfilesCollection.findOne({ userId, guildId }, { projection: { gate_count: 1 } });
      if ((profile?.gate_count || 0) >= cfg().titleCount) {
        await gameTitleService.grant(client, { userId, guildId, titleId: cfg().titleId, source: "gate_event" });
      }
    } catch (error) {
      logger.error(`gate ${event_id} 發放給 ${userId}: ${error}`);
    }
  }
}

async function settle(client: Client, doc: GateEventDoc): Promise<void> {
  const { rewards } = settleScene(doc.scene, choicesOf(doc));
  const payouts = doc.payouts ?? [...rewards].map(([userId, amount]) => ({ userId, amount }));
  let newFaces = doc.new_faces;
  if (!newFaces) {
    newFaces = [];
    for (const [userId] of choicesOf(doc)) {
      if (await isNewFace(client, doc.guildId, userId)) newFaces.push(userId);
    }
    await client.gateEventsCollection.updateOne({ event_id: doc.event_id }, { $set: { payouts, new_faces: newFaces } });
  }
  await payOut(client, { ...doc, payouts }, newFaces);
  await client.gateEventsCollection.updateOne(
    { event_id: doc.event_id },
    { $set: { status: "done", settled_at: new Date() } },
  );
}

/** 時間到的全部結算；上次中斷的接著做完。排隊執行，前一輪沒跑完不會重複。 */
export const settleDue = (client: Client): Promise<void> =>
  withUserLock("gate:settle", async () => {
    // 先關門再讀名單，截止瞬間送出的選擇才不會漏算
    await client.gateEventsCollection.updateMany(
      { status: "open", closes_at: { $lte: new Date() } },
      { $set: { status: "settling" } },
    );
    for (const doc of await client.gateEventsCollection.find({ status: "settling" }).toArray()) {
      await settle(client, doc).catch((e) => logger.error(`gate ${doc.event_id} 結算: ${e}`));
    }
  });

/** 發完獎但結果還沒貼出去的，一天內都會重試 */
export const unpublished = (client: Client): Promise<GateEventDoc[]> =>
  client.gateEventsCollection
    .find({
      status: "done",
      messageId: { $ne: null },
      published_at: { $exists: false },
      settled_at: { $gt: new Date(Date.now() - DAY_MS) },
    })
    .toArray();

export const markPublished = (client: Client, eventId: string) =>
  client.gateEventsCollection.updateOne({ event_id: eventId }, { $set: { published_at: new Date() } });
