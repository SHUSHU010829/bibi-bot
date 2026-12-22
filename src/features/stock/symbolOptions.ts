import type { AutocompleteInteraction, Client } from "discord.js";
import type { Collection, Filter } from "mongodb";
import { stockSystem } from "../../config";
import { cleanupInput } from "./symbolInput";
import type { PoolEntry } from "./priceEngine";
import type { StockMarketDoc, StockShortDoc, UserPortfolioDoc } from "../../types/db";

// /股市 的「股票代號」選項一律走 autocomplete 讀 DB。
// 原本用 addChoices 把 config 的 pool 烤進指令定義，下市換股後從 candidatePool
// 上市的新股永遠不會出現在下拉選單裡（也選得到已下市的舊股）。

const MAX_OPTIONS = 25;

/** autocomplete 要列的清單來源：現役 / 含已下市 / 自己的持股 / 自己的融券。 */
export type SymbolMode = "tradable" | "all" | "holding" | "short";

interface SymbolChoice {
  name: string;
  value: string;
}

function poolName(symbol: string): string {
  const all = [
    ...((stockSystem?.pool || []) as unknown as PoolEntry[]),
    ...((stockSystem?.candidatePool || []) as unknown as PoolEntry[]),
  ];
  return all.find((p) => p.symbol === symbol)?.name || symbol;
}

function matches(query: string, symbol: string, name: string | undefined): boolean {
  if (!query) return true;
  const q = cleanupInput(query).toLowerCase();
  if (!q) return true;
  const sym = symbol.toLowerCase();
  const nm = (name || "").toLowerCase();
  if (sym.includes(q) || (nm && nm.includes(q))) return true;
  // 玩家把選單那一行整串貼回來（「UPPI 統嘩超商」）時反向比對，選單才不會變空的
  return q.includes(sym) || (nm !== "" && q.includes(nm));
}

async function fetchStocks(client: Client, guildId: string, includeDelisted: boolean) {
  const filter: Filter<StockMarketDoc> = { guildId };
  if (!includeDelisted) filter.enabled = { $ne: false };
  return client.stockMarketCollection.find(filter).sort({ symbol: 1 }).toArray();
}

function stockOption(stock: Pick<StockMarketDoc, "symbol" | "name" | "enabled" | "listingStatus">): SymbolChoice {
  const status =
    stock.enabled === false
      ? "已下市"
      : stock.listingStatus === "warning"
        ? "⚠️ 下市整理中"
        : null;
  const name = status
    ? `${stock.symbol} ${stock.name}｜${status}`
    : `${stock.symbol} ${stock.name}`;
  return { name, value: stock.symbol };
}

async function marketOptions(
  client: Client,
  guildId: string,
  query: string,
  includeDelisted: boolean,
): Promise<SymbolChoice[]> {
  const stocks = await fetchStocks(client, guildId, includeDelisted);
  return stocks.filter((s) => matches(query, s.symbol, s.name)).map(stockOption);
}

// 持股 / 融券部位不存股票中文名，統一從現役股票表補；查無（極舊部位）才退回 config
async function nameMap(client: Client, guildId: string): Promise<Map<string, string>> {
  const stocks = await fetchStocks(client, guildId, true);
  return new Map(stocks.map((s) => [s.symbol, s.name]));
}

async function positionOptions(
  client: Client,
  interaction: AutocompleteInteraction,
  query: string,
  {
    collection,
    unit,
  }: {
    collection: Collection<UserPortfolioDoc> | Collection<StockShortDoc> | undefined;
    unit: string;
  },
): Promise<SymbolChoice[]> {
  if (!collection) return [];
  const guildId = interaction.guildId as string;
  const positions = await collection
    .find({ userId: interaction.user.id, guildId, shares: { $gt: 0 } })
    .sort({ symbol: 1 })
    .toArray();
  if (positions.length === 0) return [];

  const names = await nameMap(client, guildId);
  return positions
    .map((p) => ({ symbol: p.symbol, name: names.get(p.symbol) || poolName(p.symbol), shares: p.shares }))
    .filter((p) => matches(query, p.symbol, p.name))
    .map((p) => ({ name: `${p.symbol} ${p.name}｜${unit} ${p.shares} 股`, value: p.symbol }));
}

async function buildOptions(
  client: Client,
  interaction: AutocompleteInteraction,
  mode: SymbolMode,
  query: string,
): Promise<SymbolChoice[]> {
  const guildId = interaction.guildId as string;
  if (mode === "holding") {
    const owned = await positionOptions(client, interaction, query, {
      collection: client.userPortfolioCollection,
      unit: "持有",
    });
    // 沒有持股時仍列出全部，讓玩家選完後看到「你沒有持有 X」的明確錯誤，而不是空選單
    return owned.length > 0 ? owned : marketOptions(client, guildId, query, false);
  }
  if (mode === "short") {
    const shorted = await positionOptions(client, interaction, query, {
      collection: client.stockShortsCollection,
      unit: "融券",
    });
    return shorted.length > 0 ? shorted : marketOptions(client, guildId, query, false);
  }
  return marketOptions(client, guildId, query, mode === "all");
}

// mode：tradable（現役）/ all（含已下市，供查歷史）/ holding（自己的持股）/ short（自己的融券）
async function respondSymbolOptions(
  client: Client,
  interaction: AutocompleteInteraction,
  mode: SymbolMode,
): Promise<void> {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== "股票代號" || !client.stockMarketCollection) {
    await interaction.respond([]).catch(() => {});
    return;
  }
  const options = await buildOptions(client, interaction, mode, (focused.value || "").trim());
  await interaction.respond(options.slice(0, MAX_OPTIONS)).catch(() => {});
}

export { respondSymbolOptions };
