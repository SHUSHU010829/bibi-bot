// 賓果大廳場次生命週期：開場 → 賣卡 → 固定時間自動開球結算 → 公告 + 中獎 DM → 開下一場。
// 無需有人開房；排程每分鐘掃到 scheduledAt 到期的場次就開獎。

import "colors";
import crypto from "crypto";
import {
  AttachmentBuilder,
  type Client,
  type GuildMember,
  type SendableChannels,
} from "discord.js";
import type { AnyBulkWriteOperation, WithId } from "mongodb";

import { casino } from "../../../config";
import { buildCard } from "../bingo/engine";
import { settleRound, type BingoHallSettlement } from "./engine";
import type {
  BingoHallCardDoc,
  BingoHallRoundDoc,
} from "../../../types/db/casino";
import {
  buildAnnounce,
  buildBuyMessage,
  buildClosedMessage,
  buildWinnerDm,
} from "./render";
import type { MemberLike } from "../../../utils/memberRoles";
import grantCoins = require("../../economy/grantCoins");
import generateBingoHallCard = require("../../../utils/generateBingoHallCard");

type RoundDoc = BingoHallRoundDoc & { _id?: unknown };
type CardDoc = WithId<BingoHallCardDoc>;

function cfg() {
  return casino?.bingoHall || {};
}

export function sampleBalls(n: number): number[] {
  const pool: number[] = [];
  for (let v = 1; v <= 75; v++) pool.push(v);
  const out: number[] = [];
  for (let i = 0; i < n && pool.length > 0; i++) {
    const r = crypto.randomInt(pool.length);
    out.push(pool[r]);
    pool.splice(r, 1);
  }
  return out;
}

export async function getOpenRound(client: Client): Promise<WithId<BingoHallRoundDoc> | null> {
  if (!client.bingoHallRoundsCollection) return null;
  return client.bingoHallRoundsCollection.findOne({ status: "open" });
}

async function getChannel(client: Client): Promise<SendableChannels | null> {
  const id = cfg().announceChannelId;
  if (!id) return null;
  const ch = await client.channels.fetch(id).catch(() => null);
  // isTextBased() 窄化後仍含沒有 send 的 PartialGroupDMChannel，另存一個型別
  return ch?.isTextBased() ? (ch as SendableChannels) : null;
}

// 在公告頻道貼出該場的購買訊息（含買卡按鈕），並把 messageId 記回場次。
async function postBuyMessage(client: Client, round: RoundDoc): Promise<void> {
  const ch = await getChannel(client);
  if (!ch) return;
  const payload = buildBuyMessage(round, { ticketPrice: cfg().ticketPrice ?? 50 });
  const msg = await ch.send(payload).catch((e: unknown) => {
    console.log(`[BINGOHALL] 貼購買訊息失敗: ${e}`.yellow);
    return null;
  });
  if (msg) {
    round.messageId = msg.id;
    round.channelId = ch.id;
    await client.bingoHallRoundsCollection.updateOne(
      { roundId: round.roundId },
      { $set: { messageId: msg.id, channelId: ch.id, updatedAt: new Date() } }
    );
  }
}

// 開球後把舊購買訊息的按鈕收掉。
async function closeBuyMessage(client: Client, round: RoundDoc): Promise<void> {
  if (!round.messageId) return;
  const ch = await getChannel(client);
  if (!ch) return;
  const msg = await ch.messages.fetch(round.messageId).catch(() => null);
  if (msg) await msg.edit(buildClosedMessage(round)).catch(() => {});
}

export async function ensureOpenRound(client: Client): Promise<RoundDoc | null> {
  if (!client.bingoHallRoundsCollection) return null;
  const c = cfg();
  if (c.enabled === false) return null;

  const existing = await getOpenRound(client);
  if (existing) {
    if (!existing.messageId) await postBuyMessage(client, existing); // 重啟/舊資料兜底
    return existing;
  }

  const last = await client.bingoHallRoundsCollection
    .find({ status: "settled" })
    .sort({ roundNumber: -1 })
    .limit(1)
    .toArray();
  const carriedJackpot = last[0]?.jackpotPoolOut ?? (c.jackpotSeed ?? 0);
  const roundNumber = (last[0]?.roundNumber || 0) + 1;
  const intervalMs = (c.drawIntervalMinutes ?? 360) * 60 * 1000;
  const now = new Date();

  const doc: BingoHallRoundDoc = {
    roundId: crypto.randomUUID(),
    roundNumber,
    status: "open",
    jackpotPoolIn: carriedJackpot,
    pool: 0,
    totalCards: 0,
    scheduledAt: new Date(now.getTime() + intervalMs),
    createdAt: now,
    updatedAt: now,
  };
  try {
    await client.bingoHallRoundsCollection.insertOne(doc);
    console.log(`[BINGOHALL] 開新場 #${roundNumber}（累積大獎 ${carriedJackpot}，開球 ${doc.scheduledAt.toISOString()}）`.green);
    await postBuyMessage(client, doc);
    return doc;
  } catch (e) {
    // 11000 = unique index 撞到，代表別條路徑已經開好這一場了
    if ((e as { code?: number }).code === 11000) return getOpenRound(client);
    throw e;
  }
}

export async function buyCards(
  client: Client,
  {
    userId,
    guildId,
    username,
    count,
    member,
  }: {
    userId: string;
    guildId: string;
    username: string;
    count: number;
    member?: MemberLike;
  }
) {
  const c = cfg();
  const round = await ensureOpenRound(client);
  if (!round) return { ok: false as const, reason: "closed" as const };

  const price = c.ticketPrice ?? 50;
  const maxPer = c.maxCardsPerRound ?? 20;

  const owned = await client.bingoHallCardsCollection.countDocuments({
    roundId: round.roundId,
    userId,
  });
  if (owned + count > maxPer) {
    return { ok: false as const, reason: "max" as const, maxPer, owned };
  }

  const cost = price * count;
  const before = await client.userCoinsCollection.findOne({ userId, guildId });
  const balance = before?.totalCoins || 0;
  if (balance < cost) return { ok: false as const, reason: "balance" as const, balance, cost };

  const bet = await grantCoins(client, {
    userId,
    guildId,
    username,
    amount: -cost,
    source: "bet",
    member,
    meta: { game: "bingoHall", roundId: round.roundId, count },
  });
  if (!bet) return { ok: false as const, reason: "debit" as const };

  const now = new Date();
  const cards: BingoHallCardDoc[] = Array.from({ length: count }, () => ({
    cardId: crypto.randomUUID(),
    roundId: round.roundId,
    userId,
    guildId,
    username,
    card: buildCard(),
    pricePaid: price,
    lines: 0,
    prize: null,
    payout: 0,
    isFullHouse: false,
    createdAt: now,
  }));
  await client.bingoHallCardsCollection.insertMany(cards);

  const updated = await client.bingoHallRoundsCollection.findOneAndUpdate(
    { roundId: round.roundId, status: "open" },
    { $inc: { pool: cost, totalCards: count }, $set: { updatedAt: now } },
    { returnDocument: "after" }
  );
  const roundAfter = updated || round;
  const balanceAfter = bet.doc?.totalCoins ?? balance - cost;

  return {
    ok: true as const,
    round: roundAfter,
    cards,
    cost,
    balance: balanceAfter,
    totalCardsThisRound: owned + count,
  };
}

async function announce(
  client: Client,
  round: RoundDoc,
  settle: BingoHallSettlement,
  drawnBalls: number[]
): Promise<void> {
  const channelId = cfg().announceChannelId;
  if (!channelId) return;
  const fetched = await client.channels.fetch(channelId).catch(() => null);
  if (!fetched?.isTextBased()) return;
  const channel = fetched as SendableChannels;
  const payload = buildAnnounce({ round, settle, drawnBalls });
  await channel.send(payload).catch((e: unknown) =>
    console.log(`[BINGOHALL] announce fail: ${e}`.yellow)
  );
}

// 對每張中獎卡 DM 一張 Components v2 兌獎面板（含兌獎圖）；算圖失敗退回純面板。
async function dmWinners(
  client: Client,
  round: RoundDoc,
  settle: BingoHallSettlement,
  drawnBalls: number[],
  cardsById: Map<string, CardDoc>
): Promise<void> {
  const channelId = cfg().announceChannelId || round.channelId;
  for (const r of settle.results) {
    if (!(r.payout > 0)) continue;
    const cardDoc = cardsById.get(r.cardId);
    if (!cardDoc) continue;
    const user = await client.users.fetch(r.userId).catch(() => null);
    if (!user) continue;

    let files: AttachmentBuilder[] = [];
    let fileName: string | null = null;
    try {
      const buf = await generateBingoHallCard({
        card: cardDoc.card,
        drawnBalls,
        lines: r.lines,
        prize: r.prize,
        payout: r.payout,
        roundNumber: round.roundNumber,
        username: cardDoc.username,
      });
      fileName = `bingo-${r.cardId}.png`;
      files = [new AttachmentBuilder(buf, { name: fileName })];
    } catch (e) {
      console.log(
        `[BINGOHALL] 兌獎圖算圖失敗 ${r.cardId}: ${(e as Error).message}`.yellow
      );
    }

    const payload = buildWinnerDm({ round, result: r, fileName, channelId });
    await user.send({ ...payload, files }).catch(() => {});
  }
}

export async function settleAndAnnounce(client: Client, round: RoundDoc): Promise<void> {
  const c = cfg();
  const ballsDrawn = c.ballsDrawn ?? 30;
  const drawnBalls = sampleBalls(ballsDrawn);

  // 先收掉舊購買訊息的按鈕（避免開球後還有人點）
  await closeBuyMessage(client, round).catch(() => {});

  const cards = await client.bingoHallCardsCollection
    .find({ roundId: round.roundId })
    .toArray();

  if (cards.length === 0) {
    await client.bingoHallRoundsCollection.updateOne(
      { roundId: round.roundId },
      {
        $set: {
          status: "settled",
          drawnBalls,
          settledAt: new Date(),
          jackpotPoolOut: round.jackpotPoolIn || 0,
          updatedAt: new Date(),
        },
      }
    );
    console.log(`[BINGOHALL] #${round.roundNumber} 無人購卡，大獎滾存`.gray);
    return;
  }

  const settle = settleRound({
    cards,
    drawnBalls,
    pool: round.pool || 0,
    jackpotPoolIn: round.jackpotPoolIn || 0,
    rakePct: c.rakePct ?? 0.12,
    jackpotShare: c.jackpotShare ?? 0.4,
  });

  const cardsById = new Map(cards.map((c2) => [c2.cardId, c2]));
  const ops: AnyBulkWriteOperation<BingoHallCardDoc>[] = [];
  for (const r of settle.results) {
    ops.push({
      updateOne: {
        filter: { cardId: r.cardId },
        update: {
          $set: {
            lines: r.lines,
            prize: r.prize,
            payout: r.payout,
            isFullHouse: r.isFullHouse,
          },
        },
      },
    });
    if (r.payout > 0) {
      // results 是由 cards 算出來的，cardId 一定在表裡
      const cd = cardsById.get(r.cardId) as CardDoc;
      await grantCoins(client, {
        userId: r.userId,
        guildId: cd.guildId,
        username: r.username,
        amount: r.payout,
        source: "payout",
        meta: {
          game: "bingoHall",
          roundId: round.roundId,
          cardId: r.cardId,
          prize: r.prize,
          lines: r.lines,
        },
      });
    }
  }
  if (ops.length) await client.bingoHallCardsCollection.bulkWrite(ops, { ordered: false });

  await client.bingoHallRoundsCollection.updateOne(
    { roundId: round.roundId },
    {
      $set: {
        status: "settled",
        drawnBalls,
        settledAt: new Date(),
        jackpotPoolOut: settle.jackpotPoolOut,
        settleSummary: {
          rake: settle.rake,
          jackpotPaid: settle.jackpotPaid,
          linesPaid: settle.linesPaid,
          jackpotWinners: settle.jackpotWinners,
          lineWinners: settle.lineWinners,
        },
        updatedAt: new Date(),
      },
    }
  );

  console.log(
    `[BINGOHALL] #${round.roundNumber} 開獎完成：頭彩 ${settle.jackpotWinners} 人、連線中獎 ${settle.lineWinners} 人、頭彩滾存 ${settle.jackpotPoolOut}`.cyan
  );

  await announce(client, round, settle, drawnBalls);
  await dmWinners(client, round, settle, drawnBalls, cardsById);
}

export async function runDueDraws(client: Client): Promise<void> {
  if (!client.bingoHallRoundsCollection) return;
  const now = new Date();
  const locked = await client.bingoHallRoundsCollection.findOneAndUpdate(
    { status: "open", scheduledAt: { $lte: now } },
    { $set: { status: "drawing", updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  const round = locked;
  if (!round) {
    await ensureOpenRound(client);
    return;
  }
  await settleAndAnnounce(client, round);
  await ensureOpenRound(client);
  return runDueDraws(client); // 處理可能堆積的多場
}
