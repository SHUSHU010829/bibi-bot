import "colors";
import { DateTime } from "luxon";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { stockSystem } from "../../config";
import { MONEY_EMOJI } from "../../constants/coin";
import grantCoins from "../economy/grantCoins";
import * as portfolioService from "./portfolioService";
import { limitBounds } from "./priceEngine";
import { calcSellTax, calcDayTradeTax, routeToTreasury } from "./stockTax";
import type { StockMarketDoc, StockTransactionDoc } from "../../types/db";

type MemberLike = Parameters<typeof grantCoins>[1]["member"];

/** 下單的共同輸入。shares 為 "all" / null 時代表全倉（只有賣出與回補支援）。 */
interface TradeOpts {
  userId: string;
  guildId: string;
  username?: string;
  member?: MemberLike;
  symbol: string;
  shares: number | "all" | null | undefined;
  /** 強制賣出（下市結算）時略過跌停檢查 */
  ignoreLimit?: boolean;
}

/** 累積到下一個 tick 才反映的買 / 賣壓；config 關閉或零股時為 null。 */
export type TradeImpact = { deferred: boolean; side: string; shares: number } | null;

export type BuyResult =
  | {
      ok: false;
      reason:
        | "invalid_shares"
        | "no_symbol"
        | "delist_warning"
        | "limit_up"
        | "insufficient_balance"
        | "exceeds_max_shares"
        | "grant_failed";
      message: string;
    }
  | {
      ok: true;
      symbol: string;
      name: string;
      shares: number;
      price: number;
      totalCost: number;
      fee: number;
      totalOut: number;
      newShares: number;
      newAvgCost: number;
      balanceAfter: number;
      impact: TradeImpact;
    };

export type SellResult =
  | {
      ok: false;
      reason:
        | "no_symbol"
        | "limit_down"
        | "no_position"
        | "invalid_shares"
        | "exceeds_position"
        | "grant_failed";
      message: string;
    }
  | {
      ok: true;
      symbol: string;
      name: string;
      shares: number;
      price: number;
      proceeds: number;
      fee: number;
      sellTax: number;
      dayTradeTax: number;
      totalTax: number;
      isDayTrade: boolean;
      netProceeds: number;
      pnl: number;
      avgCost: number;
      remainingShares: number;
      balanceAfter: number;
      impact: TradeImpact;
    };

function calcFee(amount: number): number {
  const rate = stockSystem?.feeRate ?? 0.01;
  const minFee = stockSystem?.minFee ?? 5;
  return Math.max(minFee, Math.floor(amount * rate));
}

// 當日沖銷判定：同股在今日（Taipei）曾有買進紀錄。
async function hasBuyToday(
  client: Client,
  userId: string,
  guildId: string,
  symbol: string,
): Promise<boolean> {
  if (!client.stockTransactionsCollection) return false;
  const tz = stockSystem?.timezone || "Asia/Taipei";
  const today = DateTime.now().setZone(tz).toISODate() as string;
  const startOfDay = DateTime.fromISO(today, { zone: tz }).toJSDate();
  const doc = await client.stockTransactionsCollection
    .findOne({ userId, guildId, symbol, side: "buy", timestamp: { $gte: startOfDay } })
    .catch(() => null);
  return !!doc;
}

/** 漲跌停狀態；config 關閉時 bounded 為 false，此時沒有界線可讀。 */
export type LimitState =
  | { bounded: false; atUp: false; atDown: false }
  | {
      bounded: true;
      refPrice: number;
      up: number;
      down: number;
      pct: number;
      atUp: boolean;
      atDown: boolean;
    };

// 當日漲跌停狀態：以開盤價為基準，判斷現價是否已頂到 ±limitPct。
function getLimitState(market: Pick<StockMarketDoc, "openPrice" | "currentPrice">): LimitState {
  const ref = market.openPrice || market.currentPrice;
  const b = limitBounds(ref, stockSystem?.limitBoard);
  if (!b) return { bounded: false, atUp: false, atDown: false };
  return {
    bounded: true,
    refPrice: ref,
    up: b.up,
    down: b.down,
    pct: b.pct,
    atUp: market.currentPrice >= b.up,
    atDown: market.currentPrice <= b.down,
  };
}

// 交易不再即時改價：把買 / 賣壓累積到 pendingImpactShares（買為正、賣為負），
// 等下一次 tick 連同隨機波動一起反映（見 marketScheduler.tickOnce）。
async function applyTradeImpact(
  client: Client,
  market: WithId<StockMarketDoc>,
  guildId: string,
  side: "buy" | "sell",
  shares: number,
): Promise<TradeImpact> {
  const cfg = stockSystem?.priceImpact;
  if (!cfg?.enabled || !(shares > 0)) return null;
  const signed = (side === "buy" ? 1 : -1) * shares;
  await client.stockMarketCollection.updateOne(
    { _id: market._id },
    { $inc: { pendingImpactShares: signed } },
  );
  return { deferred: true, side, shares: signed };
}

async function getMarketEntry(
  client: Client,
  guildId: string,
  symbol: string,
): Promise<WithId<StockMarketDoc> | null> {
  if (!client.stockMarketCollection) return null;
  return client.stockMarketCollection.findOne({ guildId, symbol });
}

function isMarketOpen(now = new Date()): boolean {
  // 簡單時段檢查：09:00–21:00 Taipei
  const tz = stockSystem?.timezone || "Asia/Taipei";
  const openHour = stockSystem?.marketOpenHour ?? 9;
  const closeHour = stockSystem?.marketCloseHour ?? 21;
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    hour12: false,
  });
  const h = parseInt(fmt.format(now), 10);
  // 21:00 整剛好是收盤，21:00:00–21:59:59 仍視為閉市
  return h >= openHour && h < closeHour;
}

async function buyMarket(client: Client, opts: TradeOpts): Promise<BuyResult> {
  const { userId, guildId, username, member, symbol } = opts;
  const shares = opts.shares;
  if (!Number.isInteger(shares) || (shares as number) <= 0) {
    return { ok: false, reason: "invalid_shares", message: "❌ 買入股數需為正整數。" };
  }
  const qty = shares as number;

  const market = await getMarketEntry(client, guildId, symbol);
  if (!market || market.enabled === false) {
    return { ok: false, reason: "no_symbol", message: `❌ 找不到股票代號 \`${symbol}\`。` };
  }

  if (market.listingStatus === "warning") {
    return {
      ok: false,
      reason: "delist_warning",
      message: `⚠️ ${market.name}（\`${symbol}\`）進入下市整理，暫停買進，僅開放賣出出場。`,
    };
  }

  const limit = getLimitState(market);
  if (limit.bounded && limit.atUp) {
    return {
      ok: false,
      reason: "limit_up",
      message: `🚀 ${market.name}（\`${symbol}\`）已鎖漲停（+${(limit.pct * 100).toFixed(0)}%，${limit.up.toLocaleString()}），買方掛單排隊中，暫時買不進。`,
    };
  }

  const price = market.currentPrice;
  const totalCost = Math.floor(price * qty);
  const fee = calcFee(totalCost);
  const totalOut = totalCost + fee;

  // 餘額檢查
  const userCoins = await client.userCoinsCollection.findOne({ userId, guildId });
  const balance = userCoins?.totalCoins || 0;
  if (balance < totalOut) {
    return {
      ok: false,
      reason: "insufficient_balance",
      message: `${MONEY_EMOJI} 餘額不足！需要 **${totalOut.toLocaleString()}** credits（含手續費 ${fee.toLocaleString()}），目前 ${balance.toLocaleString()}。`,
    };
  }

  // 持股上限
  const maxShares = market.maxSharesPerUser ?? stockSystem?.maxSharesPerUser ?? 500;
  const existing = await portfolioService.getPosition(client, userId, guildId, symbol);
  const after = (existing?.shares || 0) + qty;
  if (after > maxShares) {
    return {
      ok: false,
      reason: "exceeds_max_shares",
      message: `🚫 超過單股持有上限（${maxShares} 股）。目前持有 ${existing?.shares || 0} 股。`,
    };
  }

  // 扣款：本金 + 手續費分兩筆
  const grantBuy = await grantCoins(client, {
    userId,
    guildId,
    username,
    amount: -totalCost,
    source: "stock_buy",
    member,
    meta: { symbol, shares: qty, price },
  });
  if (!grantBuy) {
    return { ok: false, reason: "grant_failed", message: "❌ 扣款失敗，請稍後再試。" };
  }
  await grantCoins(client, {
    userId,
    guildId,
    username,
    amount: -fee,
    source: "stock_fee",
    member,
    meta: { symbol, shares: qty, side: "buy" },
  });

  // 更新持倉
  // addPosition 只有在 userPortfolioCollection 沒掛上時才回 null，那時這個指令根本走不到這裡
  const newPos = (await portfolioService.addPosition(
    client,
    userId,
    guildId,
    symbol,
    qty,
    price,
  )) as portfolioService.PositionSnapshot;

  // 紀錄交易
  await client.stockTransactionsCollection
    .insertOne({
      userId,
      guildId,
      symbol,
      side: "buy",
      shares: qty,
      price,
      totalCost,
      fee,
      timestamp: new Date(),
    })
    .catch(() => {});

  const impact = await applyTradeImpact(client, market, guildId, "buy", qty).catch(() => null);

  return {
    ok: true,
    symbol,
    name: market.name,
    shares: qty,
    price,
    totalCost,
    fee,
    totalOut,
    newShares: newPos.shares,
    newAvgCost: newPos.avgCost,
    balanceAfter: balance - totalOut,
    impact,
  };
}

async function sellMarket(client: Client, opts: TradeOpts): Promise<SellResult> {
  const { userId, guildId, username, member, symbol } = opts;
  let shares = opts.shares;

  const market = await getMarketEntry(client, guildId, symbol);
  if (!market || market.enabled === false) {
    return { ok: false, reason: "no_symbol", message: `❌ 找不到股票代號 \`${symbol}\`。` };
  }

  const limit = getLimitState(market);
  if (limit.bounded && limit.atDown && !opts.ignoreLimit) {
    return {
      ok: false,
      reason: "limit_down",
      message: `💥 ${market.name}（\`${symbol}\`）已鎖跌停（-${(limit.pct * 100).toFixed(0)}%，${limit.down.toLocaleString()}），賣方掛單排隊中，暫時賣不掉。`,
    };
  }

  const position = await portfolioService.getPosition(client, userId, guildId, symbol);
  if (!position || position.shares <= 0) {
    return { ok: false, reason: "no_position", message: `❌ 你沒有持有 \`${symbol}\`。` };
  }

  if (shares === "all" || shares === null || shares === undefined) {
    shares = position.shares;
  }
  if (!Number.isInteger(shares) || shares <= 0) {
    return { ok: false, reason: "invalid_shares", message: "❌ 賣出股數需為正整數或 all。" };
  }
  if (shares > position.shares) {
    return {
      ok: false,
      reason: "exceeds_position",
      message: `❌ 持股不足！目前持有 ${position.shares} 股，無法賣 ${shares} 股。`,
    };
  }
  const qty = shares;

  const price = market.currentPrice;
  const proceeds = Math.floor(price * qty);
  const fee = calcFee(proceeds);
  const sellTax = calcSellTax(proceeds);
  const isDayTrade = await hasBuyToday(client, userId, guildId, symbol);
  const dayTradeTax = isDayTrade ? calcDayTradeTax(proceeds) : 0;
  const totalTax = sellTax + dayTradeTax;
  const netProceeds = proceeds - fee - totalTax;
  const pnl = Math.floor((price - position.avgCost) * qty);

  // 收入：proceeds 全額走 stock_sell（正值）；fee / 證交稅 / 當沖稅 分別另走負值 source，
  // 每日經濟報告 outflow 才能完整看到各項扣款，stock_sell 顯示真實成交金額。
  const grantSell = await grantCoins(client, {
    userId,
    guildId,
    username,
    amount: proceeds,
    source: "stock_sell",
    member,
    meta: { symbol, shares: qty, price, pnl, avgCost: position.avgCost },
  });
  if (!grantSell) {
    return { ok: false, reason: "grant_failed", message: "❌ 入帳失敗，請稍後再試。" };
  }
  await grantCoins(client, {
    userId,
    guildId,
    username,
    amount: -fee,
    source: "stock_fee",
    member,
    meta: { symbol, shares: qty, side: "sell" },
  });
  if (sellTax > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: -sellTax,
      source: "stock_tax",
      member,
      meta: { symbol, shares: qty, side: "sell" },
    });
    await routeToTreasury(client, guildId, sellTax);
  }
  if (dayTradeTax > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: -dayTradeTax,
      source: "stock_daytrade_tax",
      member,
      meta: { symbol, shares: qty, side: "sell" },
    });
    await routeToTreasury(client, guildId, dayTradeTax);
  }

  await portfolioService.reducePosition(client, userId, guildId, symbol, qty);

  await client.stockTransactionsCollection
    .insertOne({
      userId,
      guildId,
      symbol,
      side: "sell",
      shares: qty,
      price,
      proceeds,
      fee,
      sellTax,
      dayTradeTax,
      pnl,
      avgCost: position.avgCost,
      timestamp: new Date(),
    } satisfies StockTransactionDoc)
    .catch(() => {});

  const impact = await applyTradeImpact(client, market, guildId, "sell", qty).catch(() => null);

  const userCoins = await client.userCoinsCollection.findOne({ userId, guildId });
  return {
    ok: true,
    symbol,
    name: market.name,
    shares: qty,
    price,
    proceeds,
    fee,
    sellTax,
    dayTradeTax,
    totalTax,
    isDayTrade,
    netProceeds,
    pnl,
    avgCost: position.avgCost,
    remainingShares: position.shares - qty,
    balanceAfter: userCoins?.totalCoins || 0,
    impact,
  };
}

export {
  buyMarket,
  sellMarket,
  calcFee,
  isMarketOpen,
  getMarketEntry,
  getLimitState,
  applyTradeImpact,
};
export type { TradeOpts };
