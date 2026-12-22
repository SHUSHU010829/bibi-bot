// @ts-check
require("colors");
const { DateTime } = require("luxon");
const { stockSystem } = require("../../config");
const { MONEY_EMOJI } = require("../../constants/coin");
const grantCoins = require("../economy/grantCoins");
const portfolioService = require("./portfolioService");
const { limitBounds } = require("./priceEngine");
const { calcSellTax, calcDayTradeTax, routeToTreasury } = require("./stockTax");

function calcFee(amount) {
  const rate = stockSystem?.feeRate ?? 0.01;
  const minFee = stockSystem?.minFee ?? 5;
  return Math.max(minFee, Math.floor(amount * rate));
}

// 當日沖銷判定：同股在今日（Taipei）曾有買進紀錄。
async function hasBuyToday(client, userId, guildId, symbol) {
  if (!client.stockTransactionsCollection) return false;
  const tz = stockSystem?.timezone || "Asia/Taipei";
  const today = /** @type {string} */ (DateTime.now().setZone(tz).toISODate());
  const startOfDay = DateTime.fromISO(today, { zone: tz }).toJSDate();
  const doc = await client.stockTransactionsCollection
    .findOne({ userId, guildId, symbol, side: "buy", timestamp: { $gte: startOfDay } })
    .catch(() => null);
  return !!doc;
}

// 當日漲跌停狀態：以開盤價為基準，判斷現價是否已頂到 ±limitPct。
/**
 * @returns {| { bounded: false; atUp: false; atDown: false }
 *   | {
 *       bounded: true;
 *       refPrice: number;
 *       up: number;
 *       down: number;
 *       pct: number;
 *       atUp: boolean;
 *       atDown: boolean;
 *     }}
 */
function getLimitState(market) {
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
async function applyTradeImpact(client, market, guildId, side, shares) {
  const cfg = stockSystem?.priceImpact;
  if (!cfg?.enabled || !(shares > 0)) return null;
  const signed = (side === "buy" ? 1 : -1) * shares;
  await client.stockMarketCollection.updateOne(
    { _id: market._id },
    { $inc: { pendingImpactShares: signed } },
  );
  return { deferred: true, side, shares: signed };
}

async function getMarketEntry(client, guildId, symbol) {
  if (!client.stockMarketCollection) return null;
  return client.stockMarketCollection.findOne({ guildId, symbol });
}

function isMarketOpen(now = new Date()) {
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

async function buyMarket(client, opts) {
  const { userId, guildId, username, member, symbol, shares } = opts;
  if (!Number.isInteger(shares) || shares <= 0) {
    return { ok: false, reason: "invalid_shares", message: "❌ 買入股數需為正整數。" };
  }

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
  const totalCost = Math.floor(price * shares);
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
  const after = (existing?.shares || 0) + shares;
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
    meta: { symbol, shares, price },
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
    meta: { symbol, shares, side: "buy" },
  });

  // 更新持倉
  // addPosition 只有在 userPortfolioCollection 沒掛上時才回 null，那時這個指令根本走不到這裡
  const newPos = /** @type {{ shares: number; avgCost: number }} */ (
    await portfolioService.addPosition(client, userId, guildId, symbol, shares, price)
  );

  // 紀錄交易
  await client.stockTransactionsCollection.insertOne({
    userId,
    guildId,
    symbol,
    side: "buy",
    shares,
    price,
    totalCost,
    fee,
    timestamp: new Date(),
  }).catch(() => {});

  const impact = await applyTradeImpact(client, market, guildId, "buy", shares).catch(() => null);

  return {
    ok: true,
    symbol,
    name: market.name,
    shares,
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

/**
 * @typedef {{ deferred: boolean; side: string; shares: number } | null} TradeImpact
 */

/**
 * @returns {Promise<
 *   | {
 *       ok: false;
 *       reason: "no_symbol" | "limit_down" | "no_position" | "invalid_shares" | "exceeds_position" | "grant_failed";
 *       message: string;
 *     }
 *   | {
 *       ok: true;
 *       symbol: string;
 *       name: string;
 *       shares: number;
 *       price: number;
 *       proceeds: number;
 *       fee: number;
 *       sellTax: number;
 *       dayTradeTax: number;
 *       totalTax: number;
 *       isDayTrade: boolean;
 *       netProceeds: number;
 *       pnl: number;
 *       avgCost: number;
 *       remainingShares: number;
 *       balanceAfter: number;
 *       impact: TradeImpact;
 *     }
 * >}
 */
async function sellMarket(client, opts) {
  const { userId, guildId, username, member, symbol } = opts;
  let { shares } = opts;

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

  const price = market.currentPrice;
  const proceeds = Math.floor(price * shares);
  const fee = calcFee(proceeds);
  const sellTax = calcSellTax(proceeds);
  const isDayTrade = await hasBuyToday(client, userId, guildId, symbol);
  const dayTradeTax = isDayTrade ? calcDayTradeTax(proceeds) : 0;
  const totalTax = sellTax + dayTradeTax;
  const netProceeds = proceeds - fee - totalTax;
  const pnl = Math.floor((price - position.avgCost) * shares);

  // 收入：proceeds 全額走 stock_sell（正值）；fee / 證交稅 / 當沖稅 分別另走負值 source，
  // 每日經濟報告 outflow 才能完整看到各項扣款，stock_sell 顯示真實成交金額。
  const grantSell = await grantCoins(client, {
    userId,
    guildId,
    username,
    amount: proceeds,
    source: "stock_sell",
    member,
    meta: { symbol, shares, price, pnl, avgCost: position.avgCost },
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
    meta: { symbol, shares, side: "sell" },
  });
  if (sellTax > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: -sellTax,
      source: "stock_tax",
      member,
      meta: { symbol, shares, side: "sell" },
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
      meta: { symbol, shares, side: "sell" },
    });
    await routeToTreasury(client, guildId, dayTradeTax);
  }

  await portfolioService.reducePosition(client, userId, guildId, symbol, shares);

  await client.stockTransactionsCollection.insertOne({
    userId,
    guildId,
    symbol,
    side: "sell",
    shares,
    price,
    proceeds,
    fee,
    sellTax,
    dayTradeTax,
    pnl,
    avgCost: position.avgCost,
    timestamp: new Date(),
  }).catch(() => {});

  const impact = await applyTradeImpact(client, market, guildId, "sell", shares).catch(() => null);

  const userCoins = await client.userCoinsCollection.findOne({ userId, guildId });
  return {
    ok: true,
    symbol,
    name: market.name,
    shares,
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
    remainingShares: position.shares - shares,
    balanceAfter: userCoins?.totalCoins || 0,
    impact,
  };
}

module.exports = {
  buyMarket,
  sellMarket,
  calcFee,
  isMarketOpen,
  getMarketEntry,
  getLimitState,
  applyTradeImpact,
};
