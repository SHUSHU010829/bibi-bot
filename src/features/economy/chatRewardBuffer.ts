import "colors";
import type { Client } from "discord.js";
import type { Filter, WithId } from "mongodb";
import { coinSystem } from "../../config";
import type { ChatSource, UserCoins, UserCoinsDoc } from "../../types/db";
import { fields, type Fields } from "../../types/mongo";
import { todayIso } from "./coinDate";

export const CHAT_SOURCES: ChatSource[] = ["message", "voice", "reaction"];

export interface BufferedGrant {
  granted: number;
  buffered: true;
  pending: number;
  doc: WithId<UserCoinsDoc>;
}

export interface FlushResult {
  granted: number;
  claimed: Partial<Record<ChatSource, number>>;
}

interface AddToBufferOpts {
  userId: string;
  guildId: string;
  source: string;
  amount?: number;
  username?: string;
  avatarHash?: string | null;
}

const flushThreshold = (): number =>
  Math.max(1, coinSystem?.chatBuffer?.flushThreshold ?? 50);

const isChatSource = (source: string): source is ChatSource =>
  (CHAT_SOURCES as string[]).includes(source);

// 計算指定 source 已 flush 進 CoinTransactions 的今日金額（cap 檢查用）
async function getTodayFlushed(
  client: Client,
  userId: string,
  guildId: string,
  sources: ChatSource[],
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

// 表情有獨立額度，發言與語音共用一份。
function getCapInfoForSource(source: ChatSource): { cap: number; sources: ChatSource[] } {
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

const sumPending = (doc: UserCoinsDoc | null | undefined, sources: ChatSource[]): number =>
  sources.reduce((s, src) => s + (doc?.chatBuffer?.pending?.[src] || 0), 0);

// 把聊天/語音/表情金幣 inc 到 buffer，回傳實際入帳金額（已套用每日上限）
export async function addToBuffer(
  client: Client,
  opts: AddToBufferOpts,
): Promise<BufferedGrant | null> {
  if (!client.userCoinsCollection) return null;
  if (!isChatSource(opts.source)) return null;

  const requested = Math.floor(opts.amount || 0);
  if (requested <= 0) return null;

  const { cap, sources } = getCapInfoForSource(opts.source);

  const userDoc = await client.userCoinsCollection.findOne(
    { userId: opts.userId, guildId: opts.guildId },
    { projection: { chatBuffer: 1 } },
  );
  const earnedToday = await getTodayFlushed(client, opts.userId, opts.guildId, sources);
  const remainCap = cap - earnedToday - sumPending(userDoc, sources);
  if (remainCap <= 0) return null;

  const grantAmount = Math.min(requested, remainCap);
  if (grantAmount <= 0) return null;

  const now = new Date();
  const set: Fields<UserCoins> = {
    updatedAt: now,
    [`chatBuffer.lastAt.${opts.source}`]: now,
  };
  if (opts.username !== undefined) set.username = opts.username;
  if (opts.avatarHash !== undefined) set.avatarHash = opts.avatarHash;

  const updated = await client.userCoinsCollection.findOneAndUpdate(
    { userId: opts.userId, guildId: opts.guildId },
    {
      $inc: { [`chatBuffer.pending.${opts.source}`]: grantAmount },
      $set: fields<UserCoins>(set),
      $setOnInsert: fields<UserCoins>({
        userId: opts.userId,
        guildId: opts.guildId,
        createdAt: now,
      }),
    },
    { upsert: true, returnDocument: "after" },
  );
  if (!updated) return null;

  const pendingAll = sumPending(updated, CHAT_SOURCES);
  if (pendingAll >= flushThreshold()) {
    flushUserBuffer(client, opts.userId, opts.guildId, { reason: "threshold" }).catch(
      (e) => console.log(`[CHAT-BUFFER] flush on threshold: ${e}`.red),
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
): Promise<FlushResult | null> {
  if (!client.userCoinsCollection || !client.coinTransactionsCollection) return null;

  const now = new Date();
  const before = await client.userCoinsCollection.findOneAndUpdate(
    {
      userId,
      guildId,
      $or: CHAT_SOURCES.map((s) => ({
        [`chatBuffer.pending.${s}`]: { $gt: 0 },
      })),
    },
    {
      $set: fields<UserCoins>({
        "chatBuffer.pending.message": 0,
        "chatBuffer.pending.voice": 0,
        "chatBuffer.pending.reaction": 0,
        "chatBuffer.lastFlushAt": now,
        updatedAt: now,
      }),
    },
    { returnDocument: "before" },
  );
  if (!before) return null;

  const claimed: Partial<Record<ChatSource, number>> = {};
  let totalAmount = 0;
  for (const src of CHAT_SOURCES) {
    const amt = before.chatBuffer?.pending?.[src] || 0;
    if (amt > 0) {
      claimed[src] = amt;
      totalAmount += amt;
    }
  }
  if (totalAmount <= 0) return null;

  const date = todayIso();
  await client.coinTransactionsCollection
    .insertMany(
      Object.entries(claimed).map(([source, amount]) => ({
        userId,
        guildId,
        amount,
        source,
        meta: { aggregated: true, reason: opts.reason || "flush" },
        date,
        createdAt: now,
      })),
    )
    .catch((e) => console.log(`[CHAT-BUFFER] insert txns: ${e}`.red));

  const inc: Record<string, number> = {
    totalCoins: totalAmount,
    lifetimeCoins: totalAmount,
  };
  for (const [src, amt] of Object.entries(claimed)) {
    inc[`coinsFrom_${src}`] = amt;
  }
  await client.userCoinsCollection.updateOne(
    { userId, guildId },
    { $inc: inc, $set: fields<UserCoins>({ updatedAt: now }) },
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
      console.log(`[CHAT-BUFFER] flushAll user ${doc.userId}: ${e}`.red);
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
