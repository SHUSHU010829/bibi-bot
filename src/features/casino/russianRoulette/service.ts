// 俄羅斯輪盤共用收尾：開轉結算 / 取消退款。
// 由按鈕處理器與到期排程共用，靠 status 的 atomic 轉移防重複。

import type { Client, Message, SendableChannels } from "discord.js";
import type { WithId } from "mongodb";

import { casino } from "../../../config";
import { notifyEmbed } from "../notifyAbandon";
import { MONEY_EMOJI } from "../../../constants/coin";
import { resolve, modeBullets } from "./engine";
import type { RussianRouletteGameDoc } from "../../../types/db/casino";
import { buildFinishedPayload, buildCancelledPayload } from "./render";
import grantCoins = require("../../economy/grantCoins");
import logger = require("../../../utils/logger");

type RrDoc = WithId<RussianRouletteGameDoc>;

async function editTableMessage(
  client: Client,
  state: RrDoc,
  payload: Parameters<Message["edit"]>[0]
): Promise<void> {
  try {
    const fetched = await client.channels.fetch(state.channelId).catch(() => null);
    // isTextBased() 窄化後仍含沒有 send / edit 的 PartialGroupDMChannel，另存一個型別
    const channel = fetched?.isTextBased() ? (fetched as SendableChannels) : null;
    if (channel && state.messageId) {
      const msg = await channel.messages.fetch(state.messageId).catch(() => null);
      if (msg) await msg.edit(payload);
    }
  } catch (e) {
    logger.warn(`[ROULETTE] edit message failed ${state.gameId}: ${e}`);
  }
}

export async function cancelAndRefund(
  client: Client,
  gameId: string,
  { reason = "cancelled" }: { reason?: string } = {}
): Promise<{ ok: boolean }> {
  const claimed = await client.russianRouletteGamesCollection.findOneAndUpdate(
    { gameId, status: "waiting" },
    { $set: { status: "settling", updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!claimed) return { ok: false };
  const state = claimed;

  const reasonText =
    reason === "not_enough" ? "因人數不足 2 人取消" : "取消了";
  for (const p of state.players) {
    await grantCoins(client, {
      userId: p.userId,
      guildId: state.guildId,
      username: p.username,
      amount: p.ante,
      source: "payout",
      meta: { game: "russianRoulette", gameId, kind: "refund", reason },
    }).catch((e: unknown) =>
      logger.warn(`[ROULETTE] refund fail ${gameId}: ${e}`)
    );
    await notifyEmbed(client, p.userId, {
      title: "🔫 俄羅斯輪盤退款",
      description: `你加入的這桌${reasonText}，賭注 **${(p.ante || 0).toLocaleString()}** ${MONEY_EMOJI} 已退回。`,
    });
  }

  await client.russianRouletteGamesCollection.updateOne(
    { gameId },
    { $set: { status: "cancelled", cancelReason: reason, updatedAt: new Date() } }
  );
  await editTableMessage(client, state, buildCancelledPayload(state, { reason }));
  return { ok: true };
}

export async function startGame(
  client: Client,
  gameId: string
): Promise<{ ok: boolean }> {
  const cfg = casino?.russianRoulette || {};
  const rakePct = cfg.rakePct ?? 0.05;

  // 先看人數；不足 2 人就走退款流程
  const peek = await client.russianRouletteGamesCollection.findOne({ gameId, status: "waiting" });
  if (!peek) return { ok: false };
  if ((peek.players?.length || 0) < 2) {
    return cancelAndRefund(client, gameId, { reason: "not_enough" });
  }

  const claimed = await client.russianRouletteGamesCollection.findOneAndUpdate(
    { gameId, status: "waiting", $expr: { $gte: [{ $size: "$players" }, 2] } },
    { $set: { status: "settling", updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!claimed) return { ok: false };
  const state = claimed;

  const bullets = modeBullets(state.mode, state.players.length);
  const outcome = resolve(state.players, { bullets, rakePct });

  for (const w of outcome.payouts) {
    if (w.amount <= 0) continue;
    const player = state.players.find((p) => p.userId === w.userId);
    await grantCoins(client, {
      userId: w.userId,
      guildId: state.guildId,
      username: player?.username,
      amount: w.amount,
      source: "payout",
      meta: { game: "russianRoulette", gameId, kind: "win" },
    }).catch((e: unknown) =>
      logger.warn(`[ROULETTE] payout fail ${gameId}: ${e}`)
    );
  }

  const finished: RrDoc = {
    ...state,
    status: "finished",
    loserIndices: outcome.loserIndices,
    loserIds: outcome.loserIds,
    bullets: outcome.bullets,
    pot: outcome.pot,
    perWinner: outcome.perWinner,
    payouts: outcome.payouts,
  };

  await client.russianRouletteGamesCollection.updateOne(
    { gameId },
    {
      $set: {
        status: "finished",
        loserIndices: outcome.loserIndices,
        loserIds: outcome.loserIds,
        bullets: outcome.bullets,
        pot: outcome.pot,
        perWinner: outcome.perWinner,
        payouts: outcome.payouts,
        rake: outcome.rake,
        updatedAt: new Date(),
      },
    }
  );

  await editTableMessage(client, finished, buildFinishedPayload(finished));
  return { ok: true };
}
