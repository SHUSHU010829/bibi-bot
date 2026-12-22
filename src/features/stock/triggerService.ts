import "colors";
import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
  type Client,
} from "discord.js";
import type { WithId } from "mongodb";
import { stockSystem } from "../../config";
import * as portfolioService from "./portfolioService";
import * as tradeService from "./tradeService";
import { fields } from "../../types/mongo";
import type { StockMarketDoc, UserPortfolioDoc } from "../../types/db";
import type { SellResult } from "./tradeService";

// 停損 / 停利距現價要保留的最小百分比距離（避免抖動立刻觸發）
const MIN_GAP_PCT = 0.01;

/** 觸發種類。 */
export type TriggerKind = "stop_loss" | "take_profit";

/** 失敗時一併回傳的現價與可接受區間，錯誤訊息要把三者都寫給玩家看。 */
interface TriggerBounds {
  currentPrice: number;
  maxStop: number;
  minTake: number;
  name: string;
}

export type SetTriggersResult =
  | { ok: false; reason: "disabled" }
  | { ok: false; reason: "no_symbol" }
  | { ok: false; reason: "no_position"; name: string }
  | ({
      ok: false;
      reason: "bad_stop_loss" | "bad_take_profit";
    } & TriggerBounds)
  | ({
      ok: false;
      reason: "stop_above_price" | "stop_too_close" | "take_below_price" | "take_too_close";
      value: number;
    } & TriggerBounds)
  | {
      ok: true;
      symbol: string;
      currentPrice: number;
      stopLoss: number | null;
      takeProfit: number | null;
      name: string;
    };

async function setTriggers(
  client: Client,
  {
    userId,
    guildId,
    symbol,
    stopLoss,
    takeProfit,
  }: {
    userId: string;
    guildId: string;
    symbol: string;
    stopLoss?: number | string | null;
    takeProfit?: number | string | null;
  },
): Promise<SetTriggersResult> {
  if (!client.userPortfolioCollection || !client.stockMarketCollection) {
    return { ok: false, reason: "disabled" };
  }
  const market = await client.stockMarketCollection.findOne({ guildId, symbol });
  if (!market || market.enabled === false) {
    return { ok: false, reason: "no_symbol" };
  }
  const position = await portfolioService.getPosition(client, userId, guildId, symbol);
  if (!position || position.shares <= 0) {
    return { ok: false, reason: "no_position", name: market.name };
  }
  const price = market.currentPrice;

  const cleanStop = stopLoss === null || stopLoss === undefined ? null : Number(stopLoss);
  const cleanTake = takeProfit === null || takeProfit === undefined ? null : Number(takeProfit);

  const maxStop = price * (1 - MIN_GAP_PCT);
  const minTake = price * (1 + MIN_GAP_PCT);
  const bounds: TriggerBounds = { currentPrice: price, maxStop, minTake, name: market.name };

  if (cleanStop != null) {
    if (!Number.isFinite(cleanStop) || cleanStop <= 0) {
      return { ok: false, reason: "bad_stop_loss", ...bounds };
    }
    // 高於現價的「停損」多半是想填停利，錯誤訊息要分開講才有辦法自己修正
    if (cleanStop >= price) {
      return { ok: false, reason: "stop_above_price", value: cleanStop, ...bounds };
    }
    if (cleanStop >= maxStop) {
      return { ok: false, reason: "stop_too_close", value: cleanStop, ...bounds };
    }
  }
  if (cleanTake != null) {
    if (!Number.isFinite(cleanTake) || cleanTake <= 0) {
      return { ok: false, reason: "bad_take_profit", ...bounds };
    }
    if (cleanTake <= price) {
      return { ok: false, reason: "take_below_price", value: cleanTake, ...bounds };
    }
    if (cleanTake <= minTake) {
      return { ok: false, reason: "take_too_close", value: cleanTake, ...bounds };
    }
  }

  await client.userPortfolioCollection.updateOne(
    { userId, guildId, symbol },
    {
      $set: fields<UserPortfolioDoc>({
        stopLoss: cleanStop,
        takeProfit: cleanTake,
        limitLockNotified: false,
        updatedAt: new Date(),
      }),
    },
  );

  return {
    ok: true,
    symbol,
    currentPrice: price,
    stopLoss: cleanStop,
    takeProfit: cleanTake,
    name: market.name,
  };
}

async function clearTriggers(
  client: Client,
  { userId, guildId, symbol }: { userId: string; guildId: string; symbol: string },
): Promise<{ ok: boolean; reason?: string }> {
  if (!client.userPortfolioCollection) return { ok: false, reason: "disabled" };
  await client.userPortfolioCollection.updateOne(
    { userId, guildId, symbol },
    {
      $set: fields<UserPortfolioDoc>({
        stopLoss: null,
        takeProfit: null,
        limitLockNotified: false,
        updatedAt: new Date(),
      }),
    },
  );
  return { ok: true };
}

// 同一組觸發設定只自動成交 1 次，避免極端波動連續刷洗。
// 只擋「這組觸發設定生效後」才發生的自動成交（configuredAt = 觸發設定/持倉最後更新時間）；
// 玩家事後買回並重設觸發（updatedAt 會往後跳），屬於全新設定，不受舊成交紀錄影響。
async function recentlyTriggered(
  client: Client,
  {
    userId,
    guildId,
    symbol,
    configuredAt,
  }: { userId: string; guildId: string; symbol: string; configuredAt: Date | null },
): Promise<boolean> {
  if (!client.stockTransactionsCollection) return false;
  // 沒有設定時間可比對就不擋（設定觸發時一定寫入 updatedAt，理論上不會落到這）
  if (!configuredAt) return false;
  const doc = await client.stockTransactionsCollection.findOne({
    userId,
    guildId,
    symbol,
    side: "sell",
    timestamp: { $gte: configuredAt },
    "meta.autoTrigger": { $exists: true },
  });
  return !!doc;
}

// 取得受監視的部位列表（任一觸發欄位非 null）
async function listWatched(client: Client): Promise<WithId<UserPortfolioDoc>[]> {
  if (!client.userPortfolioCollection) return [];
  return client.userPortfolioCollection
    .find({
      shares: { $gt: 0 },
      $or: [
        { stopLoss: { $ne: null, $exists: true } },
        { takeProfit: { $ne: null, $exists: true } },
      ],
    })
    .toArray();
}

// 鎖跌停導致停損 / 停利暫時無法成交時，只私訊玩家一次（用 limitLockNotified 去重）。
// updateOne 的 { $ne: true } 條件保證即使 in-memory position 讀到舊值，也只有一次成功翻旗 → 只發一封。
async function notifyLimitLockedOnce(
  client: Client,
  position: WithId<UserPortfolioDoc>,
  market: WithId<StockMarketDoc>,
  kind: TriggerKind,
  price: number,
): Promise<void> {
  const { userId, guildId, symbol } = position;
  const res = await client.userPortfolioCollection
    .updateOne(
      { userId, guildId, symbol, limitLockNotified: { $ne: true } },
      { $set: fields<UserPortfolioDoc>({ limitLockNotified: true }) },
    )
    .catch(() => null);
  if (!res || res.modifiedCount !== 1) return;

  try {
    const user = await client.users.fetch(userId);
    const verb = kind === "stop_loss" ? "停損" : "停利";
    const container = new ContainerBuilder()
      .setAccentColor(0xf1c40f)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ⚠️ ${verb}暫時無法成交\n**${market.name}（${symbol}）** 已觸及你的${verb}價 **${price.toLocaleString()}**`,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `目前該股**鎖跌停**，暫時無法成交。\n系統會持續監看，一旦解鎖就立即自動全倉賣出並再通知你。`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# 觸價時間 <t:${Math.floor(Date.now() / 1000)}:R>`),
      );
    await user.send({ components: [container], flags: MessageFlags.IsComponentsV2 });
  } catch (err) {
    console.log(
      `[stock.trigger] 跌停通知 DM 失敗 user=${userId}: ${(err as Error)?.message || err}`.yellow,
    );
  }
}

/** 命中觸發並成交後的結果。 */
export interface TriggerHit {
  userId: string;
  guildId: string;
  symbol: string;
  kind: TriggerKind;
  price: number;
  result: Extract<SellResult, { ok: true }>;
}

// 對單一部位判斷是否命中觸發條件；命中即執行 sellMarket 並通知玩家
async function evaluateAndTrigger(
  client: Client,
  position: WithId<UserPortfolioDoc>,
  marketByKey: Map<string, WithId<StockMarketDoc>>,
): Promise<TriggerHit | null> {
  const { userId, guildId, symbol, shares, stopLoss, takeProfit } = position;
  const market = marketByKey.get(`${guildId}|${symbol}`);
  if (!market || market.enabled === false) return null;
  const price = market.currentPrice;

  let kind: TriggerKind | null = null;
  if (stopLoss != null && price <= stopLoss) kind = "stop_loss";
  else if (takeProfit != null && price >= takeProfit) kind = "take_profit";
  if (!kind) return null;

  const configuredAt = position.updatedAt || position.createdAt || null;
  if (await recentlyTriggered(client, { userId, guildId, symbol, configuredAt })) {
    return null;
  }

  const username = position.username || "";
  const result = await tradeService.sellMarket(client, {
    userId,
    guildId,
    username,
    member: null,
    symbol,
    shares,
  });
  if (!result.ok) {
    // 鎖跌停賣不掉：保留觸發設定、每分鐘持續重試，解鎖那刻即成交；只在第一次鎖住時私訊一次
    if (result.reason === "limit_down") {
      await notifyLimitLockedOnce(client, position, market, kind, price);
    } else {
      console.log(
        `[stock.trigger] 自動${kind === "stop_loss" ? "停損" : "停利"}賣出失敗 user=${userId} ${symbol}@${price}: ${result.reason || "unknown"}`.yellow,
      );
    }
    return null;
  }

  await client.stockTransactionsCollection
    .updateOne(
      { userId, guildId, symbol, side: "sell", timestamp: { $exists: true } },
      { $set: { "meta.autoTrigger": kind, "meta.triggerPrice": price } },
      { sort: { timestamp: -1 } },
    )
    .catch(() => {});

  await client.userPortfolioCollection
    .updateOne(
      { userId, guildId, symbol },
      { $set: fields<UserPortfolioDoc>({ stopLoss: null, takeProfit: null }) },
    )
    .catch(() => {});

  try {
    const user = await client.users.fetch(userId);
    const verb = kind === "stop_loss" ? "停損" : "停利";
    const unlockedNote = position.limitLockNotified ? "（跌停解鎖後成交）" : "";
    const pnlSign = result.pnl >= 0 ? "+" : "";
    const container = new ContainerBuilder()
      .setAccentColor(kind === "stop_loss" ? 0xe74c3c : 0x2ecc71)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 🔔 觸發${verb}自動賣出${unlockedNote}\n**${market.name}（${symbol}）**`,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `成交價　**${price.toLocaleString()}**\n` +
            `賣出　**${shares.toLocaleString()}** 股\n` +
            `成交額　${result.proceeds.toLocaleString()}（淨 **${result.netProceeds.toLocaleString()}**）\n` +
            `盈虧　**${pnlSign}${result.pnl.toLocaleString()}**`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# <t:${Math.floor(Date.now() / 1000)}:R>`),
      );
    await user.send({ components: [container], flags: MessageFlags.IsComponentsV2 });
  } catch (err) {
    console.log(`[stock.trigger] DM 失敗 user=${userId}: ${(err as Error)?.message || err}`.yellow);
  }

  return { userId, guildId, symbol, kind, price, result };
}

async function runScan(client: Client): Promise<{ scanned: number; triggered: number }> {
  if (!stockSystem?.enabled) return { scanned: 0, triggered: 0 };
  if (!tradeService.isMarketOpen()) return { scanned: 0, triggered: 0 };

  const positions = await listWatched(client);
  if (positions.length === 0) return { scanned: 0, triggered: 0 };

  const guildSymbols = new Map<string, Set<string>>();
  for (const p of positions) {
    if (!guildSymbols.has(p.guildId)) guildSymbols.set(p.guildId, new Set());
    (guildSymbols.get(p.guildId) as Set<string>).add(p.symbol);
  }

  // key 要帶 guildId：同一支股票在不同 guild 是不同的價格，只用 symbol 當 key
  // 會被後掃到的 guild 蓋掉，前一個 guild 的停損 / 停利就拿別人的報價去判斷
  const marketByKey = new Map<string, WithId<StockMarketDoc>>();
  for (const [guildId, symbols] of guildSymbols.entries()) {
    const docs = await client.stockMarketCollection
      .find({ guildId, symbol: { $in: [...symbols] } })
      .toArray();
    for (const m of docs) marketByKey.set(`${guildId}|${m.symbol}`, m);
  }

  let triggered = 0;
  for (const position of positions) {
    const hit = await evaluateAndTrigger(client, position, marketByKey).catch((err) => {
      console.log(`[stock.trigger] eval err: ${(err as Error)?.stack || err}`.red);
      return null;
    });
    if (hit) triggered++;
  }
  return { scanned: positions.length, triggered };
}

export { setTriggers, clearTriggers, runScan, MIN_GAP_PCT };
