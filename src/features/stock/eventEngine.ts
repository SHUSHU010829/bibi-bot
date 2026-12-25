import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
  type Client,
  type SendableChannels,
} from "discord.js";
import type { Filter, WithId } from "mongodb";
import { stockSystem, stockEventConfig } from "../../config";
import { applyEvent, clampToLimit } from "./priceEngine";
import { fields } from "../../types/mongo";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");
import type {
  StockEventChange,
  StockEventDef,
  StockEventDefDoc,
  StockMarketDoc,
} from "../../types/db";

/** 合併後的事件定義，多帶一個來源標記。 */
export type MergedEventDef = StockEventDef & { source: "static" | "dynamic" | "adhoc" };

interface SectorDef {
  name: string;
  symbols: string[];
}

interface FireEventOpts {
  force?: boolean;
  /** ad-hoc：直接帶入定義，不需要事先註冊 */
  customDef?: StockEventDef;
  triggeredBy?: string;
}

function getStaticEventDefs(): StockEventDef[] {
  return (stockEventConfig?.events || []) as unknown as StockEventDef[];
}

async function getDynamicEventDefs(
  client: Client,
  guildId: string,
): Promise<WithId<StockEventDefDoc>[]> {
  if (!client?.stockEventDefsCollection || !guildId) return [];
  return client.stockEventDefsCollection
    .find({ guildId, enabled: { $ne: false } })
    .toArray();
}

// 合併 static (config) + dynamic (DB) 事件定義；同 id 以 dynamic 覆蓋
async function getMergedEventDefs(client: Client, guildId: string): Promise<MergedEventDef[]> {
  const statics = getStaticEventDefs();
  const dynamics = await getDynamicEventDefs(client, guildId);
  const map = new Map<string, MergedEventDef>();
  for (const e of statics) map.set(e.id, { ...e, source: "static" });
  for (const e of dynamics) {
    map.set(e.id, {
      id: e.id,
      name: e.name,
      effect: e.effect,
      stock: e.stock,
      dir: e.dir,
      source: "dynamic",
    });
  }
  return Array.from(map.values());
}

async function findEventById(
  client: Client,
  guildId: string,
  eventId: string,
): Promise<MergedEventDef | null> {
  const defs = await getMergedEventDefs(client, guildId);
  return defs.find((e) => e.id === eventId) || null;
}

async function isOnCooldown(client: Client, guildId: string, eventId: string): Promise<boolean> {
  if (!client.stockEventsCollection) return false;
  const cooldownHours = stockEventConfig?.cooldownHours ?? 4;
  const cutoff = new Date(Date.now() - cooldownHours * 60 * 60 * 1000);
  const recent = await client.stockEventsCollection.findOne({
    guildId,
    eventId,
    timestamp: { $gte: cutoff },
  });
  return !!recent;
}

/** fireEvent 的結果；沒有任何個股變動時為 null。 */
export interface FiredEvent {
  def: MergedEventDef;
  changes: StockEventChange[];
}

// 隨機抽事件並嘗試觸發；回傳 applied 事件或 null
async function rollRandomEvent(client: Client, guildId: string): Promise<FiredEvent | null> {
  const chance = stockEventConfig?.randomEventChance ?? 0.05;
  if (Math.random() >= chance) return null;
  const events = await getMergedEventDefs(client, guildId);
  if (events.length === 0) return null;

  // 隨機抽一個還沒在 cooldown 中的
  const shuffled = [...events].sort(() => Math.random() - 0.5);
  for (const ev of shuffled) {
    if (await isOnCooldown(client, guildId, ev.id)) continue;
    return fireEvent(client, guildId, ev.id, { force: false });
  }
  return null;
}

function resolveSector(target: string): SectorDef | null {
  return ((stockSystem?.sectors || {}) as unknown as Record<string, SectorDef>)[target] || null;
}

async function applyEffectToStocks(
  client: Client,
  guildId: string,
  targetSymbol: string,
  effect: number,
): Promise<StockEventChange[]> {
  const filter: Filter<StockMarketDoc> = { guildId, enabled: { $ne: false } };
  if (targetSymbol && targetSymbol !== "ALL") {
    const sector = resolveSector(targetSymbol);
    filter.symbol = sector ? { $in: sector.symbols } : targetSymbol;
  }

  const stocks = await client.stockMarketCollection.find(filter).toArray();
  const changes: StockEventChange[] = [];
  for (const s of stocks) {
    const before = s.currentPrice;
    const raw = applyEvent(before, effect, s.floor as number);
    const after = clampToLimit(raw, s.openPrice || before, stockSystem?.limitBoard);
    if (after === before) continue;
    await client.stockMarketCollection.updateOne(
      { _id: s._id },
      { $set: fields<StockMarketDoc>({ currentPrice: after, updatedAt: new Date() }) },
    );
    // 寫入歷史報價
    if (client.stockPricesCollection) {
      await client.stockPricesCollection
        .insertOne({
          guildId,
          symbol: s.symbol,
          price: after,
          timestamp: new Date(),
          source: "event",
        })
        .catch(() => {});
    }
    changes.push({ symbol: s.symbol, name: s.name, before, after });
  }
  return changes;
}

async function fireEvent(
  client: Client,
  guildId: string,
  eventId: string,
  opts: FireEventOpts = {},
): Promise<FiredEvent | null> {
  // 支援 ad-hoc：opts.customDef 直接帶入定義（不需要事先註冊）
  const def: MergedEventDef | null = opts.customDef
    ? { ...opts.customDef, source: "adhoc" }
    : await findEventById(client, guildId, eventId);
  if (!def) return null;
  if (!opts.force && (await isOnCooldown(client, guildId, def.id))) return null;

  const changes = await applyEffectToStocks(client, guildId, def.stock, def.effect);
  if (changes.length === 0) return null;

  await client.stockEventsCollection
    .insertOne({
      guildId,
      eventId: def.id,
      name: def.name,
      effect: def.effect,
      stock: def.stock,
      dir: def.dir,
      forced: !!opts.force,
      triggeredBy: opts.triggeredBy || "system",
      changes,
      timestamp: new Date(),
    })
    .catch(() => {});

  await announceEvent(client, guildId, def, changes).catch((e) =>
    logger.warn(`[STOCK-EVENT] 推播失敗：${(e as Error)?.message || e}`),
  );

  return { def, changes };
}

async function announceEvent(
  client: Client,
  guildId: string,
  def: MergedEventDef,
  changes: StockEventChange[],
): Promise<void> {
  const channelId = guildChannelId(guildId, "stockNews");
  if (!channelId) return;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return;
  const channel = ch as SendableChannels;

  const arrow = def.dir === "up" ? "📈" : "📉";
  const pct = (def.effect * 100).toFixed(1);
  const sign = def.effect >= 0 ? "+" : "";
  const sector = resolveSector(def.stock);
  let scope: string;
  if (def.stock === "ALL") scope = "全市場";
  else if (sector) scope = sector.name;
  else scope = changes[0]?.name || def.stock;
  const title = `${arrow} 突發新聞｜${scope}`;
  let lines: string[];
  if (def.stock === "ALL") {
    // 全市場事件所有個股同幅波動，逐檔列出是重複資訊 → 摘要 + 絕對變動最大的幾檔
    const movers = [...changes]
      .sort((a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before))
      .slice(0, 3);
    lines = [`全市場 ${changes.length} 支同步 ${sign}${pct}%`];
    movers.forEach((c, i) => {
      const diff = c.after - c.before;
      const dSign = diff >= 0 ? "+" : "";
      const tag = i === 0 ? (def.dir === "up" ? "漲最多 " : "跌最多 ") : "";
      lines.push(
        `${tag}\`${c.symbol}\` ${c.name} ${c.before.toFixed(1)} → **${c.after.toFixed(1)}**（${dSign}${diff.toFixed(1)}）`,
      );
    });
  } else {
    lines = changes
      .slice(0, 6)
      .map((c) => `\`${c.symbol}\` ${c.name}：${c.before.toFixed(1)} → **${c.after.toFixed(1)}**`);
    if (changes.length > 6) lines.push(`…還有 ${changes.length - 6} 支`);
  }

  const container = new ContainerBuilder()
    .setAccentColor(def.dir === "up" ? 0x2ecc71 : 0xe74c3c)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${title}\n**${def.name}** 影響股價 ${sign}${pct}%`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**成交價變動**\n${lines.join("\n") || "（無）"}`,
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

export {
  rollRandomEvent,
  fireEvent,
  findEventById,
  isOnCooldown,
  getStaticEventDefs,
  getDynamicEventDefs,
  getMergedEventDefs,
};
