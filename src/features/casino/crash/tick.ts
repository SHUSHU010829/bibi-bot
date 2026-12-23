// 火箭 in-process tick 管理器：每局一支 setInterval，
// 負責定時 edit 訊息 + 偵測 bust / autocashout 觸發時機。
//
// 不靠 setInterval 來「派彩」也能跑（重啟後 cleanupScheduler 會接手），
// 這支只是讓玩家在 bot 線上時看到倍率動。

import type { Client, Message, TextBasedChannel } from "discord.js";
import type { MatchKeysAndValues, WithId } from "mongodb";

import { casino } from "../../../config";
import * as reminder from "../../notify/cooldownReminderService";
import { settleCrashed, settleAutoCashout, msOf, type CrashSettled } from "./engine";
import type { CrashGameDoc } from "../../../types/db/casino";
import { buildPlayingPayload, buildSettledPayload } from "./renderer";
import grantCoins = require("../../economy/grantCoins");
import logger = require("../../../utils/logger");

export const TICK_MS = 2_000;

type CrDoc = WithId<CrashGameDoc>;

interface Ticker {
  intervalId: NodeJS.Timeout;
  launchTimeout: NodeJS.Timeout | null;
}

// gameId → 這局的 setInterval（與起飛那一刻的一次性 setTimeout）
const tickers = new Map<string, Ticker>();

export function stop(gameId: string): void {
  const t = tickers.get(gameId);
  if (!t) return;
  clearInterval(t.intervalId);
  // 起飛那一刻的一次性 edit 還沒觸發就結束（例如提早被結算），一併清掉
  if (t.launchTimeout) clearTimeout(t.launchTimeout);
  tickers.delete(gameId);
}

export function isRunning(gameId: string): boolean {
  return tickers.has(gameId);
}

export async function editMessage(
  client: Client,
  { channelId, messageId }: { channelId: string; messageId?: string },
  payload: Parameters<Message["edit"]>[0],
): Promise<void> {
  try {
    if (!messageId) return;
    const channel = (await client.channels.fetch(channelId)) as TextBasedChannel | null;
    if (!channel) return;
    const msg = await channel.messages.fetch(messageId);
    if (!msg) return;
    await msg.edit(payload);
  } catch (e) {
    logger.warn(
      `[crash tick] edit failed channel=${channelId} msg=${messageId} err=${(e as Error).message}`,
    );
  }
}

// 嘗試 atomic CAS：把 playing 局推到 settled 並寫入結算欄位。
// 回傳：成功 → 更新後的 doc；失敗（已被別條路徑搶先結算）→ null
export async function tryCommitSettled(
  client: Client,
  gameId: string,
  settled: CrashSettled,
): Promise<CrDoc | null> {
  const now = new Date();
  // doc 型別是「收手 / 爆炸」兩支的聯集（result 與 cashoutAt 同進同出），驅動的
  // $set 型別會要求整包 $set 完整落在其中一支；這裡一次寫兩個相關欄位，型別上必然
  // 兩支都不符。值本身是從同一個 settled 取的，相關性在執行期是成立的。
  const update = {
    status: "settled",
    result: settled.result,
    cashoutAt: settled.cashoutAt,
    payout: settled.payout,
    updatedAt: now,
  } as MatchKeysAndValues<CrashGameDoc>;
  const result = await client.crashGamesCollection.findOneAndUpdate(
    { gameId, status: "playing" },
    { $set: update },
    { returnDocument: "after" },
  );
  if (!result || result.status !== "settled") return null;
  const doc = result;

  // 火箭落地 → 進入補燃料冷卻。若玩家有訂閱「火箭到點通知」，把冷卻結束時間更新到
  // 最新一局，讓 cron 在冷卻結束時 DM 提醒（沒訂閱者不會被建立，故不影響其他人）。
  const cooldownSec = casino?.crash?.cooldownSeconds ?? 0;
  if (cooldownSec > 0 && doc.userId && doc.guildId) {
    reminder
      .refreshIfEnabled(client, {
        userId: doc.userId,
        guildId: doc.guildId,
        type: "crash",
        readyAt: now.getTime() + cooldownSec * 1000,
      })
      .catch(() => {});
  }

  return doc;
}

// 結算為 cashout 並派彩。
export async function commitCashout(
  client: Client,
  state: CrDoc,
  settled: CrashSettled,
): Promise<{ committed: CrDoc; balanceAfter: number | undefined } | null> {
  const committed = await tryCommitSettled(client, state.gameId, settled);
  if (!committed) return null;

  const payoutResult = await grantCoins(client, {
    userId: state.userId,
    guildId: state.guildId,
    username: state.username,
    amount: settled.payout,
    source: "payout",
    meta: {
      game: "crash",
      result: settled.result,
      gameId: state.gameId,
      bet: settled.bet,
      autocashout: settled.autocashout,
      cashoutAt: settled.cashoutAt,
      bust: settled.bust,
      auto: settled.result === "cashout" && settled.cashoutAt === settled.autocashout,
    },
  });
  const balanceAfter = payoutResult?.doc?.totalCoins;
  return { committed, balanceAfter };
}

export async function commitCrashed(
  client: Client,
  state: CrDoc,
): Promise<{ committed: CrDoc; balanceAfter: number | undefined } | null> {
  const settled = settleCrashed(state);
  const committed = await tryCommitSettled(client, state.gameId, settled);
  return committed ? { committed, balanceAfter: undefined } : null;
}

export async function resolveBalance(
  client: Client,
  state: CrDoc,
  hint?: number,
): Promise<number> {
  if (typeof hint === "number") return hint;
  const after = await client.userCoinsCollection.findOne({
    userId: state.userId,
    guildId: state.guildId,
  });
  return after?.totalCoins || 0;
}

export function start(client: Client, gameDoc: CrDoc): void {
  const { gameId } = gameDoc;
  if (tickers.has(gameId)) return;

  const ctx = {
    channelId: gameDoc.channelId,
    messageId: gameDoc.messageId,
  };

  const tick = async () => {
    try {
      // 每次 tick 都重讀 DB，避免被別條路徑搶先結算後還在 edit
      const state = await client.crashGamesCollection.findOne({ gameId });
      if (!state || state.status !== "playing") {
        stop(gameId);
        return;
      }

      const now = Date.now();

      // 1. bust 時間到
      if (now >= msOf(state.bustAt)) {
        const res = await commitCrashed(client, state);
        if (res) {
          const balance = await resolveBalance(client, state);
          const payload = await buildSettledPayload(res.committed, {
            username: state.username,
            balance,
            userId: state.userId,
          });
          await editMessage(client, ctx, payload);
        }
        stop(gameId);
        return;
      }

      // 2. autocashout 時間到
      if (state.autocashoutAt && now >= msOf(state.autocashoutAt)) {
        const settled = settleAutoCashout(state);
        if (settled) {
          const res = await commitCashout(client, state, settled);
          if (res) {
            const balance = await resolveBalance(
              client,
              state,
              res.balanceAfter,
            );
            const payload = await buildSettledPayload(res.committed, {
              username: state.username,
              balance,
              userId: state.userId,
            });
            await editMessage(client, ctx, payload);
          }
        }
        stop(gameId);
        return;
      }

      // 3. 一般 tick：edit 訊息顯示當下倍率
      const balance = await resolveBalance(client, state);
      const payload = buildPlayingPayload(state, {
        username: state.username,
        balance,
        userId: state.userId,
      });
      await editMessage(client, ctx, payload);
    } catch (e) {
      logger.error(`[crash tick] gameId=${gameId} err=${(e as Error).message}`);
    }
  };

  // 起飛準時切換：火箭真正升空那一刻補一次 edit，讓「收手」按鈕剛好亮起。
  // （蓄勢期間 buildPlayingPayload 會把按鈕關著，過了 startedAt 才會亮）
  const startedAtMs = msOf(gameDoc.startedAt);
  const bustAtMs = msOf(gameDoc.bustAt);
  const launchDelayMs = startedAtMs - Date.now();

  let launchTimeout: NodeJS.Timeout | null = null;
  if (launchDelayMs > 0) {
    launchTimeout = setTimeout(async () => {
      try {
        // 已被搶先結算就不畫飛行畫面；剛好同時 bust 的瞬爆局交給 tick 收尾
        if (Date.now() >= bustAtMs) return;
        const state = await client.crashGamesCollection.findOne({ gameId });
        if (!state || state.status !== "playing") return;
        const balance = await resolveBalance(client, state);
        const payload = buildPlayingPayload(state, {
          username: state.username,
          balance,
          userId: state.userId,
        });
        await editMessage(client, ctx, payload);
      } catch (e) {
        logger.error(`[crash launch] gameId=${gameId} err=${(e as Error).message}`);
      }
    }, launchDelayMs);
  }

  const intervalId = setInterval(tick, TICK_MS);
  tickers.set(gameId, { intervalId, launchTimeout });
}
