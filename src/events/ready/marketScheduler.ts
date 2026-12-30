import "colors";

import { registerCron } from "../../utils/cronRegistry";
import {
AttachmentBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags
} from "discord.js";
import { DateTime } from "luxon";

import { stockSystem } from "../../config";
import type { MarketSentiment, StockMarketDoc } from "../../types/db/stock";
import type { WithId } from "mongodb";
import { nextPriceAdvanced, nextFairValue, stockDrift, poolParams, poolInitialPrice, clampToLimit, limitBounds, priceImpact } from "../../features/stock/priceEngine";
import { rollRandomEvent } from "../../features/stock/eventEngine";
import { isMarketOpen } from "../../features/stock/tradeService";
import { renderMultiLine } from "../../features/stock/chartRenderer";
import { getDailyVolume } from "../../features/stock/volumeService";
import { runMarginScan } from "../../features/stock/shortService";
import { backfillPoolStocks } from "../../features/stock/seedService";
import * as treasuryService from "../../features/stock/treasuryService";
import { errMessage } from "../../utils/errorInfo";
import type { Client, SendableChannels } from "discord.js";
import { guildChannelId, isModuleEnabled } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

const SENTIMENT_LABEL = {
  bull: "🐂 牛市",
  bear: "🐻 熊市",
  sideways: "🦀 震盪",
};

// tick 心跳計數（節流用）：每 N 次成功 tick log 一次摘要，確認排程還活著。
let tickCount = 0;

function pickWeightedSentiment(weights: Record<string, number> | undefined): MarketSentiment {
  const entries = Object.entries(weights || {}).filter(([, w]) => Number(w) > 0);
  if (entries.length === 0) return "sideways";
  const total = entries.reduce((s, [, w]) => s + Number(w), 0);
  let r = Math.random() * total;
  for (const [k, w] of entries) {
    r -= Number(w);
    if (r <= 0) return k as MarketSentiment;
  }
  return entries[entries.length - 1][0] as MarketSentiment;
}

async function rotateSentimentOnce(client: Client) {
  const cfg = stockSystem?.sentimentRotation;
  if (!cfg?.enabled) return { rotated: 0 };
  const guildIds = await listGuildIdsWithMarket(client);
  let rotated = 0;
  for (const guildId of guildIds) {
    const stocks = await client.stockMarketCollection
      .find({ guildId, enabled: { $ne: false } })
      .toArray();
    if (stocks.length === 0) continue;
    // config 的 defaultMarketSentiment 型別上只是字串
    const prev = (stocks[0]?.marketSentiment ||
      stockSystem?.defaultMarketSentiment ||
      "sideways") as MarketSentiment;
    const next = pickWeightedSentiment(cfg.weights);
    await client.stockMarketCollection.updateMany(
      { guildId, enabled: { $ne: false } },
      { $set: { marketSentiment: next, sentimentUpdatedAt: new Date() } }
    );
    if (cfg.announce !== false) {
      await announceSentimentChange(client, guildId, prev, next).catch((e) =>
        logger.warn(`[STOCK] sentiment announce failed guild=${guildId}: ${e?.message || e}`)
      );
    }
    if (prev !== next) rotated += 1;
  }
  return { rotated };
}

async function announceSentimentChange(
  client: Client,
  guildId: string,
  prev: MarketSentiment,
  next: MarketSentiment,
) {
  const channelId = guildChannelId(guildId, "stockNews");
  if (!channelId) return;
  const channel = (await client.channels.fetch(channelId).catch(() => null)) as SendableChannels | null;
  if (!channel?.isTextBased?.()) return;
  if (prev === next) return;
  const color = next === "bull" ? 0x2ecc71 : next === "bear" ? 0xe74c3c : 0x95a5a6;
  const container = new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🧭 市場情緒切換\n今日市場情緒：**${SENTIMENT_LABEL[next] || next}**（前日：${SENTIMENT_LABEL[prev] || prev}）`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
      ),
    );
  await channel
    .send({ components: [container], flags: MessageFlags.IsComponentsV2 as const })
    .catch(() => {});
}

async function listGuildIdsWithMarket(client: Client) {
  if (!client.stockMarketCollection) return [];
  const guildIds = await client.stockMarketCollection.distinct("guildId", { enabled: { $ne: false } });
  return guildIds.filter((guildId) => isModuleEnabled(guildId, "stock"));
}

async function tickOnce(client: Client) {
  if (!isMarketOpen()) {
    return { ticked: 0, skipped: "market_closed" };
  }
  const guildIds = await listGuildIdsWithMarket(client);
  let ticked = 0;
  let failed = 0;
  for (const guildId of guildIds) {
    let stocks;
    try {
      stocks = await client.stockMarketCollection
        .find({ guildId, enabled: { $ne: false } })
        .toArray();
    } catch (e) {
      failed += 1;
      logger.warn(`[STOCK] tick 讀取個股失敗 guild=${guildId}: ${errMessage(e) || e}`);
      continue;
    }
    for (const s of stocks) {
      // 單一個股資料異常（缺欄位 / 引擎邊界）必須就地吞掉、換下一檔續跑。
      // 否則整批 tick 會直接拋錯，連續 3 次觸發 cronRegistry 自動停用 → 整個
      // 股市價格從此凍結、不再寫 StockPrices，網站「1 小時」走勢圖就變空。
      try {
        const sentiment = s.marketSentiment || stockSystem?.defaultMarketSentiment || "sideways";
        const drift = stockDrift(s.symbol, sentiment);
        const sigma = poolParams(s.symbol)?.sigma ?? s.sigma;
        const stepped = nextPriceAdvanced(
          {
            lastPrice: s.currentPrice,
            momentum: s.momentum || 0,
            fairValue: s.fairValue || s.currentPrice,
          },
          { sigma, drift, floor: s.floor, symbol: s.symbol },
        );
        const raw = stepped.price;
        const ref = s.openPrice || s.currentPrice;
        let next = clampToLimit(raw, ref, stockSystem?.limitBoard);

        // 累積的買 / 賣壓在此一次反映（買為正、賣為負）。單 tick 衝擊沿用
        // maxStepFrac 上限，超過上限的股數結轉到下一個 tick 慢慢消化。
        const impactCfg = stockSystem?.priceImpact;
        const pending = s.pendingImpactShares || 0;
        const update: {
          currentPrice: number;
          momentum: number;
          updatedAt: Date;
          pendingImpactShares?: number;
        } = { currentPrice: next, momentum: stepped.momentum, updatedAt: new Date() };
        if (impactCfg?.enabled && pending !== 0) {
          const perShare = impactCfg.perShareFrac ?? 0;
          const capShares = perShare > 0 ? (impactCfg.maxStepFrac ?? 0.05) / perShare : Math.abs(pending);
          const applyShares = Math.min(Math.abs(pending), capShares);
          const impacted = priceImpact(next, applyShares, pending > 0 ? "buy" : "sell", impactCfg, s.floor);
          next = clampToLimit(impacted.price, ref, stockSystem?.limitBoard);
          update.currentPrice = next;
          update.pendingImpactShares = pending - Math.sign(pending) * applyShares;
        }

        await client.stockMarketCollection.updateOne(
          { _id: s._id },
          { $set: update }
        );
        // 價格歷史（走勢圖資料源）：currentPrice 已寫入，這筆失敗不該讓整檔 tick
        // 算失敗，但必須 log——之前這裡吞掉錯誤，遇到連線斷 / 容量滿時網站走勢圖
        // 停在最後一筆成功的時間，log 卻毫無線索，無從判斷卡在哪。
        await client.stockPricesCollection.insertOne({
          guildId,
          symbol: s.symbol,
          price: next,
          timestamp: new Date(),
          source: "tick",
        }).catch((e) =>
          logger.error(`[STOCK] tick 價格歷史寫入失敗 ${s.symbol} guild=${guildId}: ${e?.message || e}`)
        );
        ticked += 1;
      } catch (e) {
        failed += 1;
        logger.warn(`[STOCK] tick 個股失敗 ${s?.symbol} guild=${guildId}: ${errMessage(e) || e}`);
      }
    }
  }

  // 價格更新後掃描融券部位，浮虧過大者強制回補（斷頭）
  await runMarginScan(client).catch((e) =>
    logger.warn(`[STOCK] margin scan failed: ${e?.message || e}`)
  );

  // 成功且快速的 tick 不會寫 CronJobLog（cronRegistry 只記慢 / 失敗 run），操作者
  // 無從確認「tick 還活著、有沒有在寫價」。節流心跳：每 heartbeatEvery 次 log 一次
  // 摘要；只要有寫入失敗就必 log（升成 error），讓股價凍結當下能立刻分辨是連線斷還是容量滿。
  tickCount += 1;
  // config 目前沒有 tickHeartbeatEvery，實際一律是 30 次一跳；留著讓之後想調時改 config 就好。
  const heartbeatEvery = (stockSystem as { tickHeartbeatEvery?: number }).tickHeartbeatEvery ?? 30;
  if (failed > 0 || tickCount % heartbeatEvery === 0) {
    const line = `[STOCK] tick 心跳：ticked=${ticked} failed=${failed} guilds=${guildIds.length}`;
    if (failed > 0) logger.error(line);
    else logger.debug(line);
  }

  return { ticked, failed, guilds: guildIds.length };
}

// 突發事件 roll + 播報重繪，與價格 tick 拆開跑（較低頻，避免 Discord 編輯過於頻繁撞 rate limit）。
async function broadcastOnce(client: Client) {
  if (!isMarketOpen()) {
    return { skipped: "market_closed" };
  }
  const guildIds = await listGuildIdsWithMarket(client);
  for (const guildId of guildIds) {
    const fired = await rollRandomEvent(client, guildId).catch((e) => {
      logger.warn(`[STOCK] rollRandomEvent failed guild=${guildId}: ${e?.message || e}`);
      return null;
    });
    // 平常就地編輯同一則播報（含圖片）；有觸發事件時才另發新的一則
    await postMarketBroadcast(client, guildId, { forceNew: !!fired }).catch((e) =>
      logger.warn(`[STOCK] broadcast failed guild=${guildId}: ${e?.message || e}`)
    );
  }
  return { guilds: guildIds.length };
}

async function postMarketBroadcast(client: Client, guildId: string, opts: { forceNew?: boolean } = {}) {
  const channelId = guildChannelId(guildId, "stockBoard");
  if (!channelId) return;
  const channel = (await client.channels.fetch(channelId).catch(() => null)) as SendableChannels | null;
  if (!channel?.isTextBased?.()) return;

  const stocks = await client.stockMarketCollection
    .find({ guildId, enabled: { $ne: false } })
    .sort({ symbol: 1 })
    .toArray();
  if (stocks.length === 0) return;

  const historyPoints = stockSystem?.chart?.historyPoints ?? 20;
  const tickMinutes = stockSystem?.tickIntervalMinutes ?? 5;
  const broadcastMinutes = stockSystem?.broadcastIntervalMinutes ?? 5;
  const series = await Promise.all(
    stocks.map(async (s) => {
      const points = await client.stockPricesCollection
        .find({ guildId, symbol: s.symbol })
        .sort({ timestamp: -1 })
        .limit(historyPoints)
        .toArray();
      return { symbol: s.symbol, name: s.name, points: points.reverse() };
    })
  );

  const minutes = historyPoints * tickMinutes;
  const timeLabel =
    minutes >= 60
      ? `${(minutes / 60).toFixed(minutes % 60 === 0 ? 0 : 1)} 小時`
      : `${minutes} 分鐘`;
  const sentiment = stocks[0]?.marketSentiment || stockSystem?.defaultMarketSentiment || "sideways";
  const sentimentLabel = SENTIMENT_LABEL[sentiment as MarketSentiment] || sentiment;

  // 每檔完整數據（現價 / 今日% / 週高低 / 成交量）放進走勢圖下方的表格，
  // 訊息文字只留漲跌停摘要，避免股票數量一多就變成一長串文字牆。
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const stats: {
    symbol: string;
    name: string;
    price: number;
    changePct: number;
    weekHigh: number;
    weekLow: number;
    volume: number;
    netVol: number;
    limit: "up" | "down" | null;
  }[] = [];
  const limitTags: string[] = [];
  for (const s of stocks) {
    const open = s.openPrice || s.currentPrice;
    const chg = open > 0 ? ((s.currentPrice - open) / open) * 100 : 0;
    const weekly = await client.stockPricesCollection
      .find({ guildId, symbol: s.symbol, timestamp: { $gte: weekAgo } })
      .toArray();
    const weekPrices = weekly.map((w) => w.price);
    const wh = weekPrices.length ? Math.max(...weekPrices, s.currentPrice) : s.currentPrice;
    const wl = weekPrices.length ? Math.min(...weekPrices, s.currentPrice) : s.currentPrice;

    let totalShares = 0;
    let netVol = 0;
    try {
      const vol = await getDailyVolume(client, { guildId, symbol: s.symbol });
      totalShares = vol.totalShares || 0;
      netVol = (vol.buyShares || 0) - (vol.sellShares || 0);
    } catch (volErr) {
      logger.warn(`[STOCK] broadcast volume fetch failed (${s.symbol}): ${errMessage(volErr)}`);
    }

    const bounds = limitBounds(open, stockSystem?.limitBoard);
    let limit: "up" | "down" | null = null;
    if (bounds) {
      if (s.currentPrice >= bounds.up) {
        limit = "up";
        limitTags.push(`🚀 ${s.name}`);
      } else if (s.currentPrice <= bounds.down) {
        limit = "down";
        limitTags.push(`💥 ${s.name}`);
      }
    }

    stats.push({
      symbol: s.symbol,
      name: s.name,
      price: s.currentPrice,
      changePct: chg,
      weekHigh: wh,
      weekLow: wl,
      volume: totalShares,
      netVol,
      limit,
    });
  }

  const buf = renderMultiLine(series, {
    title: `逼逼股市｜最近 ${timeLabel}各股漲跌`,
    stats,
  });
  const attachment = new AttachmentBuilder(buf, { name: "stock_market.png" });

  // 下次更新時間：對齊播報間隔（價格 tick 較快，但這張圖每 broadcastMinutes 才重繪）
  const now = new Date();
  const mins = now.getMinutes();
  const nextTickMin = (Math.floor(mins / broadcastMinutes) + 1) * broadcastMinutes;
  const next = new Date(now);
  next.setMinutes(nextTickMin % 60, 0, 0);
  if (nextTickMin >= 60) next.setHours(next.getHours() + 1);
  const epoch = Math.floor(next.getTime() / 1000);
  const nowEpoch = Math.floor(now.getTime() / 1000);

  let treasuryLine: string | null = null;
  if (stockSystem?.treasury?.enabled) {
    try {
      const [tre, tax] = await Promise.all([
        treasuryService.getTreasury(client, guildId),
        treasuryService.getTodayTaxBreakdown(client, guildId),
      ]);
      treasuryLine =
        `🏛️ 證交所國庫 **${(tre.balance || 0).toLocaleString()}** credits｜今日入庫 ${tax.toTreasury.toLocaleString()}\n` +
        `-# 每週日 20:00 交易抽獎 + 散戶回饋`;
    } catch (e) {
      logger.warn(`[STOCK] broadcast treasury fetch failed: ${errMessage(e) || e}`);
    }
  }

  const container = new ContainerBuilder()
    .setAccentColor(0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 📈 逼逼股市\n市場情緒：${sentimentLabel}　下次更新：<t:${epoch}:R>`,
      ),
    )
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
          .setURL("attachment://stock_market.png")
          .setDescription("市場走勢與各股數據"),
      ),
    );

  if (limitTags.length > 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`漲跌停：${limitTags.join("　")}`),
    );
  }

  if (treasuryLine) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(treasuryLine),
    );
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# 🕒 更新於 <t:${nowEpoch}:t>（<t:${nowEpoch}:R>）・完整數據見上圖`,
    ),
  );

  const payload = {
    components: [container],
    files: [attachment],
    flags: MessageFlags.IsComponentsV2 as const,
  };
  const store = client.stockBroadcastCollection;
  const state = store ? await store.findOne({ guildId }).catch(() => null) : null;

  // 沒觸發事件且已有進行中的播報 → 就地編輯同一則（含換圖、刷新 footer 時間）
  if (!opts.forceNew && state?.messageId && state.channelId === channelId) {
    const existing = await channel.messages.fetch(state.messageId).catch(() => null);
    if (existing) {
      const edited = await existing
        .edit({ ...payload, attachments: [] })
        .catch((e) => {
          logger.warn(`[STOCK] broadcast edit failed: ${e?.message || e}`);
          return null;
        });
      if (edited) return;
    }
  }

  // 首次、換頻道、原訊息被刪、或本次有觸發事件 → 另發一則新的並記錄為進行中
  const sent = await channel
    .send(payload)
    .catch((e) => {
      logger.warn(`[STOCK] broadcast send failed: ${e?.message || e}`);
      return null;
    });
  if (sent && store) {
    await store
      .updateOne(
        { guildId },
        { $set: { guildId, channelId, messageId: sent.id, updatedAt: new Date() } },
        { upsert: true },
      )
      .catch(() => {});
  }
}

async function runOpen(client: Client) {
  const guildIds = await listGuildIdsWithMarket(client);
  for (const guildId of guildIds) {
    // 把現價寫入今日 openPrice，並依情緒微調合理價（供均值回歸）
    const stocks = await client.stockMarketCollection.find({ guildId, enabled: { $ne: false } }).toArray();
    for (const s of stocks) {
      const sentiment = s.marketSentiment || stockSystem?.defaultMarketSentiment || "sideways";
      // 整理期個股不錨定，維持崩到地板的 fairValue；其餘向掛牌價緩步收斂。
      const anchor = s.listingStatus === "warning" ? null : poolInitialPrice(s.symbol);
      const fairValue = nextFairValue(s.fairValue || s.currentPrice, sentiment, anchor);
      await client.stockMarketCollection.updateOne(
        { _id: s._id },
        { $set: { openPrice: s.currentPrice, openedAt: new Date(), fairValue } }
      );
    }
    await postOpenReport(client, guildId, stocks).catch(() => {});
    // 每日開盤另起一則全新的 ticker，當天後續 tick 就地編輯這則
    await postMarketBroadcast(client, guildId, { forceNew: true }).catch((e) =>
      logger.warn(`[STOCK] open broadcast failed guild=${guildId}: ${e?.message || e}`)
    );
  }
  return { guilds: guildIds.length };
}

async function postOpenReport(
  client: Client,
  guildId: string,
  stocks: WithId<StockMarketDoc>[],
) {
  const channelId = guildChannelId(guildId, "stockReport");
  if (!channelId) return;
  const channel = (await client.channels.fetch(channelId).catch(() => null)) as SendableChannels | null;
  if (!channel?.isTextBased?.()) return;
  const lines = stocks.map(
    (s: WithId<StockMarketDoc>) => `\`${s.symbol}\` ${s.name}：開盤 **${(s.currentPrice).toFixed(1)}**`
  );
  const container = new ContainerBuilder()
    .setAccentColor(0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🔔 逼逼股市｜今日開盤\n${lines.join("\n") || "（無上市股票）"}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
      ),
    );
  await channel
    .send({ components: [container], flags: MessageFlags.IsComponentsV2 as const })
    .catch(() => {});
}

async function runClose(client: Client) {
  const guildIds = await listGuildIdsWithMarket(client);
  for (const guildId of guildIds) {
    await postCloseReport(client, guildId).catch((e) =>
      logger.warn(`[STOCK] close report failed guild=${guildId}: ${e?.message || e}`)
    );
  }
  return { guilds: guildIds.length };
}

async function postCloseReport(client: Client, guildId: string) {
  const channelId = guildChannelId(guildId, "stockReport");
  if (!channelId) return;
  const channel = (await client.channels.fetch(channelId).catch(() => null)) as SendableChannels | null;
  if (!channel?.isTextBased?.()) return;

  const stocks = await client.stockMarketCollection
    .find({ guildId, enabled: { $ne: false } })
    .toArray();
  const rows = stocks.map((s) => {
    const open = s.openPrice || s.currentPrice;
    const change = open > 0 ? ((s.currentPrice - open) / open) * 100 : 0;
    return {
      symbol: s.symbol,
      name: s.name,
      current: s.currentPrice,
      open,
      change,
    };
  });

  const sortedDesc = [...rows].sort((a, b) => b.change - a.change);
  const gainers = sortedDesc.slice(0, 3).filter((r) => r.change > 0);
  const losers = sortedDesc.slice(-3).reverse().filter((r) => r.change < 0);

  // 成交量統計（今日 stock_buy + stock_sell 筆數，依 symbol 分組）
  // DateTime.now() 必定有效，toISODate() 不會是 null
  const today = DateTime.now().setZone(stockSystem?.timezone || "Asia/Taipei").toISODate() as string;
  const startOfDay = DateTime.fromISO(today, { zone: stockSystem?.timezone || "Asia/Taipei" }).toJSDate();
  let topVolumeLine = "—";
  if (client.stockTransactionsCollection) {
    const volAgg = await client.stockTransactionsCollection
      .aggregate([
        { $match: { guildId, timestamp: { $gte: startOfDay } } },
        { $group: { _id: "$symbol", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 1 },
      ])
      .toArray();
    if (volAgg[0]) {
      topVolumeLine = `${volAgg[0]._id}（${volAgg[0].count} 筆）`;
    }
  }

  // 今日事件
  let eventLine = "（無）";
  if (client.stockEventsCollection) {
    const events = await client.stockEventsCollection
      .find({ guildId, timestamp: { $gte: startOfDay } })
      .sort({ timestamp: -1 })
      .limit(3)
      .toArray();
    if (events.length > 0) {
      eventLine = events
        .map((e) => `${e.name}（${e.effect >= 0 ? "+" : ""}${(e.effect * 100).toFixed(1)}%）`)
        .join("、");
    }
  }

  // 證交所國庫：今日各稅進帳 / 銷毀 / 餘額（透明公示回饋股民）
  let treasuryLine: string | null = null;
  if (stockSystem?.treasury?.enabled) {
    try {
      const [tre, tax] = await Promise.all([
        treasuryService.getTreasury(client, guildId),
        treasuryService.getTodayTaxBreakdown(client, guildId),
      ]);
      const parts: string[] = [];
      if (tax.sell > 0) parts.push(`證交稅 ${tax.sell.toLocaleString()}`);
      if (tax.dayTrade > 0) parts.push(`當沖稅 ${tax.dayTrade.toLocaleString()}`);
      if (tax.div > 0) parts.push(`配息稅 ${tax.div.toLocaleString()}`);
      const intakeLine = parts.length ? parts.join("・") : "今日無進帳";
      treasuryLine =
        `**🏛️ 證交所國庫**\n` +
        `今日稅收 ${tax.total.toLocaleString()}（${intakeLine}）\n` +
        `　↳ 入庫 ${tax.toTreasury.toLocaleString()}・銷毀 ${tax.burned.toLocaleString()}\n` +
        `國庫餘額 **${(tre.balance || 0).toLocaleString()}** credits\n` +
        `-# 每週回饋股民（交易抽獎 + 散戶回饋）`;
    } catch (e) {
      logger.warn(`[STOCK] treasury close section failed: ${errMessage(e) || e}`);
    }
  }

  const fmtList = (list: { symbol: string; change: number }[]) =>
    list
      .map(
        (r, i: number) =>
          `${i + 1}. \`${r.symbol}\` ${r.change >= 0 ? "+" : ""}${r.change.toFixed(2)}%`,
      )
      .join("\n") || "—";

  const container = new ContainerBuilder()
    .setAccentColor(0xf1c40f)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "# 📊 逼逼股市｜今日收盤報告",
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**漲幅榜**\n${fmtList(gainers)}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**跌幅榜**\n${fmtList(losers)}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**成交量最高**\n${topVolumeLine}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**今日事件**\n${eventLine}`,
      ),
    );

  if (treasuryLine) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(treasuryLine));
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
    ),
  );

  await channel
    .send({ components: [container], flags: MessageFlags.IsComponentsV2 as const })
    .catch(() => {});
}

async function marketScheduler(client: Client) {
  if (!stockSystem?.enabled) {
    logger.debug(`[STOCK] 股市系統未啟用，跳過排程`);
    return;
  }
  if (!client.stockMarketCollection) {
    logger.warn(`[STOCK] DB 未連線，跳過排程`);
    return;
  }

  const tz = stockSystem.timezone || "Asia/Taipei";

  await backfillPoolStocks(client)
    .then((r) => {
      if (r.inserted > 0) logger.info(`[STOCK] 補上市 ${r.inserted} 檔新股`);
    })
    .catch((e) => logger.warn(`[STOCK] pool backfill failed: ${e?.message || e}`));

  // 既有個股補上 P4 引擎狀態（動能 / 合理價），避免 legacy doc 缺欄位
  await client.stockMarketCollection
    .updateMany(
      { fairValue: { $exists: false } },
      [{ $set: { fairValue: "$currentPrice", momentum: 0 } }],
    )
    .catch((e) => logger.warn(`[STOCK] engine state backfill failed: ${e?.message || e}`));

  registerCron(client, {
    name: "stock.tick",
    label: "股市價格 tick",
    schedule: stockSystem.tickCronSchedule || "* * * * *",
    timezone: tz,
    // 每分鐘心跳：短暫 DB 抖動不該讓它被永久停用（停了就得重啟 bot 才恢復，
    // 期間股價凍結、網站走勢圖變空）。個股層級的錯誤已在 tickOnce 內就地隔離。
    maxConsecutiveErrors: Infinity,
    runner: () => tickOnce(client),
  });

  registerCron(client, {
    name: "stock.broadcast",
    label: "股市播報 / 事件",
    schedule: stockSystem.broadcastCronSchedule || "*/5 * * * *",
    timezone: tz,
    runner: () => broadcastOnce(client),
  });

  registerCron(client, {
    name: "stock.open",
    label: "股市開盤",
    schedule: stockSystem.openCronSchedule || "0 9 * * *",
    timezone: tz,
    runner: () => runOpen(client),
  });

  registerCron(client, {
    name: "stock.close",
    label: "股市收盤",
    schedule: stockSystem.closeCronSchedule || "0 21 * * *",
    timezone: tz,
    runner: () => runClose(client),
  });

  const sentimentCfg = stockSystem.sentimentRotation;
  if (sentimentCfg?.enabled) {
    registerCron(client, {
      name: "stock.sentimentRotation",
      label: "股市情緒輪換",
      schedule: sentimentCfg.cronSchedule || "0 9 * * *",
      timezone: tz,
      runner: () => rotateSentimentOnce(client),
    });
  }
}

export = Object.assign(marketScheduler, {
  tickOnce: tickOnce,
  broadcastOnce: broadcastOnce,
  runOpen: runOpen,
  runClose: runClose,
  postMarketBroadcast: postMarketBroadcast,
  rotateSentimentOnce: rotateSentimentOnce,
});
