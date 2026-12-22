import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from "discord.js";
import type { Client } from "discord.js";
import type { Filter, WithId } from "mongodb";
import { DateTime } from "luxon";
import { coinHistory } from "../../config";
import { MONEY_EMOJI } from "../../constants/coin";
import { requireIsoDate } from "../../utils/isoDate";
import type { CoinTransaction } from "../../types/db";

export const BUTTON_PREFIX = "coinhist";
const TZ = "Asia/Taipei";

export type HistoryPeriod = "today" | "week" | "month" | "all";
export type HistoryDirection = "all" | "in" | "out";

/** /我的金流紀錄 的三個篩選條件，按鈕翻頁時原樣塞進 customId */
export interface HistoryFilters {
  direction: HistoryDirection;
  category: string;
  period: HistoryPeriod;
}

export interface HistoryQueryOpts extends HistoryFilters {
  userId: string;
  guildId: string;
  page?: number;
}

export interface HistoryResult {
  rows: WithId<CoinTransaction>[];
  total: number;
  pageSize: number;
  page: number;
  inflow: number;
  outflow: number;
}

export const PERIOD_LABELS: Record<HistoryPeriod, string> = {
  today: "今日",
  week: "本週",
  month: "本月",
  all: "近 30 天",
};

export const DIRECTION_LABELS: Record<HistoryDirection, string> = {
  all: "全部進出",
  in: "📥 入帳",
  out: "📤 出帳",
};

function getDateFilter(period: HistoryPeriod): Filter<CoinTransaction> {
  const now = DateTime.now().setZone(TZ);
  switch (period) {
    case "today":
      return { date: requireIsoDate(now) };
    case "week":
      return { date: { $gte: requireIsoDate(now.startOf("week")) } };
    case "month":
      return { date: { $gte: requireIsoDate(now.startOf("month")) } };
    case "all":
    default:
      return {};
  }
}

type CategoryDef = { label?: string; sources?: string[] };

function categoryDef(category: string): CategoryDef | undefined {
  return (coinHistory?.categories as Record<string, CategoryDef> | undefined)?.[category];
}

function getCategorySources(category: string): string[] | null {
  if (category === "all") return null;
  return categoryDef(category)?.sources || null;
}

export function getCategoryLabel(category: string): string {
  if (category === "all") return "全部來源";
  return categoryDef(category)?.label || category;
}

function getSourceLabel(source: string): string {
  return (coinHistory?.sourceLabels as Record<string, string> | undefined)?.[source] || `❓ ${source}`;
}

function buildMatch({ userId, guildId, direction, category, period }: HistoryQueryOpts): Filter<CoinTransaction> {
  const match: Filter<CoinTransaction> = { userId, guildId, ...getDateFilter(period) };
  const categorySources = getCategorySources(category);
  if (categorySources) match.source = { $in: categorySources };
  if (direction === "in") match.amount = { $gt: 0 };
  if (direction === "out") match.amount = { $lt: 0 };
  return match;
}

export async function queryHistory(client: Client, opts: HistoryQueryOpts): Promise<HistoryResult> {
  const pageSize = coinHistory?.pageSize || 10;
  const page = Math.max(0, opts.page || 0);
  const match = buildMatch(opts);

  const col = client.coinTransactionsCollection;
  const [rows, summary, total] = await Promise.all([
    col
      .find(match)
      .sort({ createdAt: -1 })
      .skip(page * pageSize)
      .limit(pageSize)
      .toArray(),
    col
      .aggregate<{ inflow: number; outflow: number }>([
        { $match: match },
        {
          $group: {
            _id: null,
            inflow: {
              $sum: { $cond: [{ $gt: ["$amount", 0] }, "$amount", 0] },
            },
            outflow: {
              $sum: { $cond: [{ $lt: ["$amount", 0] }, "$amount", 0] },
            },
          },
        },
      ])
      .toArray(),
    col.countDocuments(match),
  ]);

  const s = summary[0] || { inflow: 0, outflow: 0 };
  return {
    rows,
    total,
    pageSize,
    page,
    inflow: s.inflow || 0,
    outflow: s.outflow || 0,
  };
}

function formatTimestamp(row: CoinTransaction): string {
  if (row.createdAt) {
    const ts = Math.floor(new Date(row.createdAt).getTime() / 1000);
    return `<t:${ts}:R>`;
  }
  return row.date || "—";
}

function formatRow(row: CoinTransaction): string {
  const amount = row.amount || 0;
  const isIn = amount > 0;
  const sign = isIn ? "+" : "-";
  const arrow = isIn ? "🟢" : "🔴";
  const formatted = `${sign}${Math.abs(amount).toLocaleString()}`.padStart(9);
  const label = getSourceLabel(row.source);
  return `${arrow} \`${formatted}\` ・ ${label} ・ ${formatTimestamp(row)}`;
}

function buildPagerCustomId({
  ownerId,
  direction,
  category,
  period,
  page,
}: HistoryFilters & { ownerId: string; page: number }): string {
  return `${BUTTON_PREFIX}_${ownerId}_${direction}_${category}_${period}_${page}`;
}

export function parsePagerCustomId(
  customId: string | null | undefined,
): (HistoryFilters & { ownerId: string; page: number }) | null {
  if (!customId?.startsWith(`${BUTTON_PREFIX}_`)) return null;
  const parts = customId.split("_");
  if (parts.length !== 6) return null;
  const [, ownerId, direction, category, period, pageStr] = parts;
  const page = parseInt(pageStr, 10);
  if (!Number.isFinite(page)) return null;
  // customId 由 buildPagerCustomId 自己組出來，direction / period 一定是這兩個聯集的成員；
  // 真的被竄改時行為與轉換前相同（走 buildMatch 的 default 分支）。
  return {
    ownerId,
    direction: direction as HistoryDirection,
    category,
    period: period as HistoryPeriod,
    page,
  };
}

export function buildContainer({
  result,
  filters,
  displayName,
  ownerId,
}: {
  result: HistoryResult;
  filters: HistoryFilters;
  displayName: string;
  ownerId: string;
}): ContainerBuilder {
  const { rows, total, page, pageSize, inflow, outflow } = result;
  const net = inflow + outflow;
  const accent = net >= 0 ? 0x2ecc71 : 0xe74c3c;

  const header =
    `**${displayName}** 的金流紀錄\n` +
    `📅 期間：**${PERIOD_LABELS[filters.period]}** ・ 方向：**${DIRECTION_LABELS[filters.direction]}** ・ 來源：**${getCategoryLabel(filters.category)}**`;

  const summary =
    `🟢 入帳合計：**+${inflow.toLocaleString()}**\n` +
    `🔴 出帳合計：**${outflow.toLocaleString()}**\n` +
    `${net >= 0 ? "📈" : "📉"} 淨額：**${net >= 0 ? "+" : ""}${net.toLocaleString()}** ${MONEY_EMOJI}\n` +
    `🧾 符合條件：共 **${total.toLocaleString()}** 筆`;

  const container = new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🧾 我的金流紀錄`),
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large),
    )
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(header))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(summary))
    .addSeparatorComponents(new SeparatorBuilder());

  if (!rows.length) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        page === 0
          ? "📭 這個條件下沒有任何金流紀錄。\n-# 試著放寬期間或切換方向/來源篩選"
          : "📭 已經是最後一頁了。",
      ),
    );
  } else {
    const listText = rows.map(formatRow).join("\n");
    const pageStart = page * pageSize + 1;
    const pageEnd = page * pageSize + rows.length;
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**第 ${pageStart}–${pageEnd} 筆**（共 ${total.toLocaleString()} 筆）\n${listText}`,
      ),
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const hasPrev = page > 0;
  const hasNext = page + 1 < totalPages;

  if (hasPrev || hasNext) {
    const maxPage = (coinHistory?.maxPage ?? 20) - 1;
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(
          buildPagerCustomId({
            ownerId,
            direction: filters.direction,
            category: filters.category,
            period: filters.period,
            page: Math.max(0, page - 1),
          }),
        )
        .setLabel("較新")
        .setEmoji("⬅️")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(!hasPrev),
      new ButtonBuilder()
        .setCustomId(`${BUTTON_PREFIX}_noop_${page}_${totalPages}`)
        .setLabel(`第 ${page + 1} / ${Math.min(totalPages, maxPage + 1)} 頁`)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(
          buildPagerCustomId({
            ownerId,
            direction: filters.direction,
            category: filters.category,
            period: filters.period,
            page: Math.min(maxPage, page + 1),
          }),
        )
        .setLabel("較舊")
        .setEmoji("➡️")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(!hasNext || page >= maxPage),
    );
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addActionRowComponents(row);
  }

  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 紀錄保留 30 天 ・ 🟢 入帳 / 🔴 出帳 ・ 想換條件就重新呼叫 \`/我的金流紀錄\``,
      ),
    );

  return container;
}

