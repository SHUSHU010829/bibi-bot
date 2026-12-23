import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { coinSystem } from "../../config";
import { fields, type Fields } from "../../types/mongo";
import { requireIsoDate } from "../../utils/isoDate";
import type { Filter } from "mongodb";
import type { UserCoinsDoc } from "../../types/db";
import logger = require("../../utils/logger");

export const CHAT_SOURCES = ["message", "voice", "reaction"] as const;

export type ChatSource = (typeof CHAT_SOURCES)[number];

export interface AddToBufferOpts {
  userId: string;
  guildId: string;
  source: string;
  amount: number;
  username?: string;
  avatarHash?: string | null;
}

export interface AddToBufferResult {
  granted: number;
  buffered: true;
  pending: number;
  doc: UserCoinsDoc;
}

function cfg() {
  return coinSystem?.chatBuffer || {};
}

function todayIso(): string {
  const tz = coinSystem?.daily?.resetTimezone || "Asia/Taipei";
  return requireIsoDate(DateTime.now().setZone(tz));
}

function flushThreshold(): number {
  return Math.max(1, cfg().flushThreshold ?? 50);
}

// 計算指定 source 已 flush 進 CoinTransactions 的今日金額（cap 檢查用）
async function getTodayFlushed(
  client: Client,
  userId: string,
  guildId: string,
  sources: readonly string[],
): Promise<number> {
  if (!client.coinTransactionsCollection) return 0;
  const agg = await client.coinTransactionsCollection
    .aggregate<{ total: number }>([
      {
        $match: {
          userId,
          guildId,
          source: { $in: sources },
          date: todayIso(),
        },
      },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ])
    .toArray();
  return agg[0]?.total || 0;
}

function getCapInfoForSource(source: string): { cap: number; sources: ChatSource[] } {
  if (source === "reaction") {
    return {
      cap: coinSystem?.reaction?.dailyCapPerUser ?? 10,
      sources: ["reaction"],
    };
  }
  return {
    cap: coinSystem?.messageVoiceDailyCap ?? 200,
    sources: ["message", "voice"],
  };
}

function pendingOf(doc: UserCoinsDoc | null | undefined, source: ChatSource): number {
  return doc?.chatBuffer?.pending?.[source] || 0;
}

// 把聊天/語音/表情金幣 inc 到 buffer，回傳實際入帳金額（已套用每日上限）
export async function addToBuffer(
  client: Client,
  opts: AddToBufferOpts,
): Promise<AddToBufferResult | null> {
  if (!client.userCoinsCollection) return null;
  if (!CHAT_SOURCES.includes(opts.source as ChatSource)) return null;
  const source = opts.source as ChatSource;

  const requested = Math.floor(opts.amount || 0);
  if (requested <= 0) return null;

  const { cap, sources } = getCapInfoForSource(source);

  const userDoc = await client.userCoinsCollection.findOne(
    { userId: opts.userId, guildId: opts.guildId },
    { projection: { chatBuffer: 1 } },
  );
  const pendingInCap = sources.reduce((s, src) => s + pendingOf(userDoc, src), 0);
  const earnedToday = await getTodayFlushed(client, opts.userId, opts.guildId, sources);
  const remainCap = cap - earnedToday - pendingInCap;
  if (remainCap <= 0) return null;

  const grantAmount = Math.min(requested, remainCap);
  if (grantAmount <= 0) return null;

  const now = new Date();
  const set: Fields<UserCoinsDoc> = { updatedAt: now };
  set[`chatBuffer.lastAt.${source}`] = now;
  if (opts.username !== undefined) set.username = opts.username;
  if (opts.avatarHash !== undefined) set.avatarHash = opts.avatarHash;

  const inc = { [`chatBuffer.pending.${source}`]: grantAmount };

  const updated = await client.userCoinsCollection.findOneAndUpdate(
    { userId: opts.userId, guildId: opts.guildId },
    {
      $inc: inc,
      $set: fields<UserCoinsDoc>(set),
      $setOnInsert: fields<UserCoinsDoc>({
        userId: opts.userId,
        guildId: opts.guildId,
        createdAt: now,
      }),
    },
    { upsert: true, returnDocument: "after" },
  );
  if (!updated) return null;

  const pendingAll = CHAT_SOURCES.reduce((s, src) => s + pendingOf(updated, src), 0);
  if (pendingAll >= flushThreshold()) {
    flushUserBuffer(client, opts.userId, opts.guildId, { reason: "threshold" }).catch(
      (e) => logger.error(`[CHAT-BUFFER] flush on threshold: ${e}`),
    );
  }

  return {
    granted: grantAmount,
    buffered: true,
    pending: pendingAll,
    doc: updated,
  };
}

// 原子地把指定玩家的 buffer 歸零，並把累積金額寫入 CoinTransactions / totalCoins。
// 同一玩家併發呼叫只有一次會真正寫入。
export async function flushUserBuffer(
  client: Client,
  userId: string,
  guildId: string,
  opts: { reason?: string } = {},
): Promise<{ granted: number; claimed: Partial<Record<ChatSource, number>> } | null> {
  if (!client.userCoinsCollection || !client.coinTransactionsCollection) return null;

  const before = await client.userCoinsCollection.findOneAndUpdate(
    {
      userId,
      guildId,
      $or: CHAT_SOURCES.map((s) => ({
        [`chatBuffer.pending.${s}`]: { $gt: 0 },
      })),
    },
    {
      $set: fields<UserCoinsDoc>({
        "chatBuffer.pending.message": 0,
        "chatBuffer.pending.voice": 0,
        "chatBuffer.pending.reaction": 0,
        "chatBuffer.lastFlushAt": new Date(),
        updatedAt: new Date(),
      }),
    },
    { returnDocument: "before" },
  );
  if (!before) return null;

  const claimed: Partial<Record<ChatSource, number>> = {};
  let totalAmount = 0;
  for (const src of CHAT_SOURCES) {
    const amt = pendingOf(before, src);
    if (amt > 0) {
      claimed[src] = amt;
      totalAmount += amt;
    }
  }
  if (totalAmount <= 0) return null;

  const date = todayIso();
  const now = new Date();
  const txns = Object.entries(claimed).map(([source, amount]) => ({
    userId,
    guildId,
    amount,
    source,
    meta: { aggregated: true, reason: opts.reason || "flush" },
    date,
    createdAt: now,
  }));
  await client.coinTransactionsCollection
    .insertMany(txns)
    .catch((e) => logger.error(`[CHAT-BUFFER] insert txns: ${e}`));

  const inc: Record<string, number> = { totalCoins: totalAmount, lifetimeCoins: totalAmount };
  for (const [src, amt] of Object.entries(claimed)) {
    inc[`coinsFrom_${src}`] = amt;
  }
  await client.userCoinsCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: fields<UserCoinsDoc>({ updatedAt: now }) },
  );

  return { granted: totalAmount, claimed };
}

// 掃所有有 pending 的 buffer 統一 flush（給每日 cron 用）
export async function flushAllBuffers(
  client: Client,
  guildId: string | null = null,
): Promise<{ flushed: number; total: number }> {
  if (!client.userCoinsCollection) return { flushed: 0, total: 0 };
  const filter: Filter<UserCoinsDoc> = {
    $or: CHAT_SOURCES.map((s) => ({
      [`chatBuffer.pending.${s}`]: { $gt: 0 },
    })),
  };
  if (guildId) filter.guildId = guildId;

  const cursor = client.userCoinsCollection
    .find(filter)
    .project<{ userId: string; guildId: string }>({ userId: 1, guildId: 1 });

  let flushed = 0;
  let total = 0;
  for await (const doc of cursor) {
    const res = await flushUserBuffer(client, doc.userId, doc.guildId, {
      reason: "scheduled",
    }).catch((e) => {
      logger.error(`[CHAT-BUFFER] flushAll user ${doc.userId}: ${e}`);
      return null;
    });
    if (res && res.granted > 0) {
      flushed += 1;
      total += res.granted;
    }
  }
  return { flushed, total };
}

// 讀指定玩家某個聊天 source 的上次 inc 時間（給 cooldown 檢查用）
export async function getLastChatAt(
  client: Client,
  userId: string,
  guildId: string,
  source: ChatSource,
): Promise<Date | null> {
  if (!client.userCoinsCollection) return null;
  const doc = await client.userCoinsCollection.findOne(
    { userId, guildId },
    { projection: { [`chatBuffer.lastAt.${source}`]: 1 } },
  );
  const ts = doc?.chatBuffer?.lastAt?.[source];
  return ts ? new Date(ts) : null;
}
