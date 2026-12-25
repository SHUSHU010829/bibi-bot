import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
  type Client,
  type SendableChannels,
} from "discord.js";
import { stockSystem } from "../../config";
import grantCoins from "../economy/grantCoins";
import { MONEY_EMOJI } from "../../constants/coin";
import { calcDividendTax, routeToTreasury } from "./stockTax";
import type { PoolEntry } from "./priceEngine";
import type { StockMarketDoc } from "../../types/db";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

interface DividendCfg {
  enabled?: boolean;
  cronSchedule?: string;
  timezone?: string;
  weeksPerYear?: number;
  minPayoutPerHolder?: number;
}

/** 單一股東的本週入帳，彙總成 DM 用。 */
interface RecipientDetail {
  userId: string;
  shares: number;
  payout: number;
}

/** 單一個股的本週派息結果。 */
export interface DividendSummary {
  symbol: string;
  name: string;
  annualYield: number;
  currentPrice: number;
  perSharePerWeek: number;
  recipients: number;
  totalPaid: number;
  totalTax: number;
  recipientDetails: RecipientDetail[];
}

/** payoutForStock 吃的最小形狀（下市結算也會拿非 DB 文件呼叫）。 */
type StockLike = Pick<StockMarketDoc, "symbol" | "name" | "currentPrice">;

function getDividendConfig(): DividendCfg {
  return (stockSystem?.dividend || {}) as DividendCfg;
}

function getPoolBySymbol(symbol: string): PoolEntry | null {
  return ((stockSystem?.pool || []) as unknown as PoolEntry[]).find((p) => p.symbol === symbol) || null;
}

// 計算單筆持倉的本週應發配息
function computePayout(
  shares: number,
  currentPrice: number,
  annualYield: number,
  weeksPerYear: number,
  minPerHolder: number,
): number {
  if (shares <= 0 || annualYield <= 0 || currentPrice <= 0) return 0;
  const raw = (shares * currentPrice * annualYield) / weeksPerYear;
  const floored = Math.floor(raw);
  if (floored >= 1) return floored;
  return minPerHolder || 1;
}

async function payoutForStock(
  client: Client,
  guildId: string,
  stockDoc: StockLike,
): Promise<DividendSummary | null> {
  const cfg = getDividendConfig();
  const weeksPerYear = cfg.weeksPerYear || 52;
  const minPerHolder = cfg.minPayoutPerHolder ?? 1;

  const poolEntry = getPoolBySymbol(stockDoc.symbol);
  const annualYield = poolEntry?.dividendYield ?? 0;
  if (annualYield <= 0) return null;

  const holders = await client.userPortfolioCollection
    .find({ guildId, symbol: stockDoc.symbol, shares: { $gt: 0 } })
    .toArray();
  if (holders.length === 0) return null;

  const perSharePerWeek = (stockDoc.currentPrice * annualYield) / weeksPerYear;
  let totalPaid = 0;
  let totalTax = 0;
  let recipients = 0;
  const recipientDetails: RecipientDetail[] = [];

  for (const h of holders) {
    const gross = computePayout(
      h.shares,
      stockDoc.currentPrice,
      annualYield,
      weeksPerYear,
      minPerHolder,
    );
    if (gross <= 0) continue;
    const tax = calcDividendTax(gross);
    const net = gross - tax;
    try {
      const result = await grantCoins(client, {
        userId: h.userId,
        guildId,
        amount: net,
        source: "stock_dividend",
        meta: {
          symbol: stockDoc.symbol,
          shares: h.shares,
          perSharePerWeek: Number(perSharePerWeek.toFixed(4)),
          annualYield,
          gross,
          tax,
        },
      });
      if (result) {
        totalPaid += result.granted;
        recipients += 1;
        recipientDetails.push({
          userId: h.userId,
          shares: h.shares,
          payout: result.granted,
        });
        if (tax > 0) {
          await grantCoins(client, {
            userId: h.userId,
            guildId,
            amount: -tax,
            source: "stock_div_tax",
            meta: { symbol: stockDoc.symbol, shares: h.shares, gross },
          }).catch(() => {});
          await routeToTreasury(client, guildId, tax).catch(() => {});
          totalTax += tax;
        }
        await client.stockTransactionsCollection
          .insertOne({
            userId: h.userId,
            guildId,
            symbol: stockDoc.symbol,
            side: "dividend",
            shares: h.shares,
            price: stockDoc.currentPrice,
            payout: result.granted,
            divTax: tax,
            annualYield,
            timestamp: new Date(),
          })
          .catch(() => {});
      }
    } catch (e) {
      logger.warn(
        `[DIV] grantCoins failed user=${h.userId} symbol=${stockDoc.symbol}: ${(e as Error)?.message || e}`);
    }
  }

  return {
    symbol: stockDoc.symbol,
    name: stockDoc.name,
    annualYield,
    currentPrice: stockDoc.currentPrice,
    perSharePerWeek: Number(perSharePerWeek.toFixed(4)),
    recipients,
    totalPaid,
    totalTax,
    recipientDetails,
  };
}

async function payoutAll(client: Client, guildId: string): Promise<DividendSummary[]> {
  if (!client.stockMarketCollection || !client.userPortfolioCollection) return [];
  const stocks = await client.stockMarketCollection
    .find({ guildId, enabled: { $ne: false } })
    .toArray();
  const summaries: DividendSummary[] = [];
  for (const s of stocks) {
    const result = await payoutForStock(client, guildId, s);
    if (result && result.recipients > 0) summaries.push(result);
  }
  return summaries;
}

async function announce(
  client: Client,
  guildId: string,
  summaries: DividendSummary[],
): Promise<void> {
  const channelId = guildChannelId(guildId, "stockReport");
  if (!channelId) return;
  if (summaries.length === 0) return;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return;
  const channel = ch as SendableChannels;

  const totalAll = summaries.reduce((a, b) => a + b.totalPaid, 0);
  const totalRecipientHits = summaries.reduce((a, b) => a + b.recipients, 0);
  const totalTaxAll = summaries.reduce((a, b) => a + (b.totalTax || 0), 0);

  const lines = summaries.map((s) => {
    const yieldPct = (s.annualYield * 100).toFixed(1);
    return (
      `\`${s.symbol}\` ${s.name}\n` +
      `　每股 **${s.perSharePerWeek.toFixed(2)}** credits` +
      `（年化 ${yieldPct}%・現價 ${s.currentPrice.toFixed(1)}）\n` +
      `　共發放 ${s.recipients} 位股東 **${s.totalPaid.toLocaleString()}** credits`
    );
  });

  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 📨 逼逼股市｜本週配息派發\n${lines.join("\n\n")}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**本週總配發**\n${totalAll.toLocaleString()} credits（累計 ${totalRecipientHits} 筆派息）${totalTaxAll > 0 ? `\n-# 已代扣股利稅共 ${totalTaxAll.toLocaleString()} credits，撥入證交所國庫` : ""}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
      ),
    );

  await channel
    .send({ components: [container], flags: MessageFlags.IsComponentsV2 })
    .catch(() => {});
}

interface DmEntry {
  userId: string;
  total: number;
  items: Array<{
    symbol: string;
    name: string;
    shares: number;
    payout: number;
    annualYield: number;
    currentPrice: number;
    perSharePerWeek: number;
  }>;
}

// 彙總每位用戶在各股的本週配息，逐一 DM
async function sendDmNotifications(
  client: Client,
  summaries: DividendSummary[] | null | undefined,
): Promise<void> {
  if (!summaries || summaries.length === 0) return;

  const perUser = new Map<string, DmEntry>();
  for (const s of summaries) {
    for (const r of s.recipientDetails || []) {
      let entry = perUser.get(r.userId);
      if (!entry) {
        entry = { userId: r.userId, total: 0, items: [] };
        perUser.set(r.userId, entry);
      }
      entry.total += r.payout;
      entry.items.push({
        symbol: s.symbol,
        name: s.name,
        shares: r.shares,
        payout: r.payout,
        annualYield: s.annualYield,
        currentPrice: s.currentPrice,
        perSharePerWeek: s.perSharePerWeek,
      });
    }
  }

  for (const entry of perUser.values()) {
    try {
      const user = await client.users.fetch(entry.userId).catch(() => null);
      if (!user) continue;

      const lines = entry.items
        .sort((a, b) => b.payout - a.payout)
        .map((it) => {
          const yieldPct = (it.annualYield * 100).toFixed(1);
          return (
            `\`${it.symbol}\` ${it.name}\n` +
            `　持股 **${it.shares}** ｜ 每股 ${it.perSharePerWeek.toFixed(2)}（年化 ${yieldPct}%）\n` +
            `　本次入帳 **${it.payout.toLocaleString()}** credits`
          );
        });

      const container = new ContainerBuilder()
        .setAccentColor(0x2ecc71)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# ${MONEY_EMOJI} 你本週的股息入帳\n${lines.join("\n\n")}`,
          ),
        )
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `**本週合計**\n**${entry.total.toLocaleString()}** credits（共 ${entry.items.length} 支股票）`,
          ),
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
          ),
        );

      await user
        .send({
          components: [container],
          flags: MessageFlags.IsComponentsV2,
        })
        .catch(() => {});
    } catch (e) {
      logger.warn(`[DIV] DM 失敗 user=${entry.userId}: ${(e as Error)?.message || e}`);
    }
  }
}

export { payoutAll, payoutForStock, announce, sendDmNotifications, computePayout };
