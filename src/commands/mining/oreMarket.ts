import {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { mining, fishing, farming } from "../../config";
import orePriceEngine = require("../../features/oreMarket/orePriceEngine");
import type { Choice } from "../../utils/choiceInput";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 礦石 + 魚類 + 農產品選項，value 格式 "ore:<key>" / "fish:<key>" / "crop:<key>"
function itemChoices() {
  const choices: Choice[] = [];
  for (const [key, def] of Object.entries(mining?.ores || {})) {
    if (!def.price) continue;
    choices.push({ name: `${def.name}（礦石）`, value: `ore:${key}` });
  }
  for (const [key, def] of Object.entries(fishing?.fish || {})) {
    choices.push({ name: `${def.name}（魚類）`, value: `fish:${key}` });
  }
  for (const [key, def] of Object.entries(farming?.crops || {})) {
    choices.push({ name: `${def.name}（農產品）`, value: `crop:${key}` });
  }
  return choices.slice(0, 25);
}

// config 的查表物件在 JSON 推論下是逐鍵的字面值型別，但這些 key 來自 autocomplete
// 的選項值，所以查表時統一當 Record 看（不放寬 config 自己的型別）。
const oreDefs = (mining?.ores || {}) as Record<
  string,
  NonNullable<typeof mining.ores>[keyof NonNullable<typeof mining.ores>] | undefined
>;
const fishDefs = (fishing?.fish || {}) as Record<
  string,
  NonNullable<typeof fishing.fish>[keyof NonNullable<typeof fishing.fish>] | undefined
>;
const cropDefs = (farming?.crops || {}) as Record<
  string,
  NonNullable<typeof farming.crops>[keyof NonNullable<typeof farming.crops>] | undefined
>;

function fmtDate(dateStr: string | null | undefined) {
  if (!dateStr || dateStr.length !== 8) return dateStr || "";
  return `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`;
}

function trendLabel(cur: number, base: number) {
  if (!base) return "▬";
  const pct = Math.round((cur / base - 1) * 100);
  if (pct > 0) return `▲ +${pct}%`;
  if (pct < 0) return `▼ ${pct}%`;
  return "▬ ±0%";
}

const SPARK = "▁▂▃▄▅▆▇█";

function sparkline(values: number[]) {
  if (!values.length) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values
    .map((v) => SPARK[Math.round(((v - min) / span) * (SPARK.length - 1))])
    .join("");
}

// ── 單一礦石近 7 天走勢 ──────────────────────────────────────────────────────
async function renderOreTrend(client: Client, oreKey: string) {
  const def = oreDefs[oreKey];
  // 比照魚／農產品那兩支：沒有定義就回 null，由呼叫端給「找不到」訊息
  if (!def) return null;
  const history = await orePriceEngine.getPriceHistory(client, oreKey, 7);

  const today = await orePriceEngine.getDailyPrices(client);
  const todayStr = today.date;
  const todayPrice = today.prices?.[oreKey];
  if (typeof todayPrice === "number" && !history.some((h) => h.date === todayStr)) {
    history.push({ date: todayStr, price: todayPrice });
  }

  const base = def.price || 0;
  if (!history.length) {
    return new ContainerBuilder()
      .setAccentColor(0x3498db)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${def.emoji || "⛏️"} ${def.name} 價格走勢\n基礎價 **${base.toLocaleString()}** 幣\n\n尚無歷史行情紀錄，明天起會逐日累積 📈`,
        ),
      );
  }

  const lines = history.map((h) => {
    const tag = h.date === todayStr ? "（今日）" : "";
    return `\`${fmtDate(h.date)}\`${tag}　${h.price.toLocaleString()} 幣　${trendLabel(h.price, base)}`;
  });

  return new ContainerBuilder()
    .setAccentColor(0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${def.emoji || "⛏️"} ${def.name} 價格走勢\n基礎價 **${base.toLocaleString()}** 幣　近 ${history.length} 天`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`${sparkline(history.map((h) => h.price))}\n${lines.join("\n")}`),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("-# 行情每日 00:00 更新（台北時間）"),
    );
}

// ── 單一魚類近 7 天走勢 ──────────────────────────────────────────────────────
async function renderFishTrend(client: Client, fishKey: string) {
  const def = fishDefs[fishKey];
  if (!def) return null;

  const history = await orePriceEngine.getFishPriceHistory(client, fishKey, 7);

  const today = await orePriceEngine.getDailyFishPrices(client);
  const todayStr = today.date;
  const todayPrice = today.prices?.[fishKey];
  if (typeof todayPrice === "number" && !history.some((h) => h.date === todayStr)) {
    history.push({ date: todayStr, price: todayPrice });
  }

  const base = def.price || 0;
  if (!history.length) {
    return new ContainerBuilder()
      .setAccentColor(0x2ecc71)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${def.emoji} ${def.name} 價格走勢\n基礎價 **${base.toLocaleString()}** 幣\n\n尚無歷史行情紀錄，明天起會逐日累積 📈`,
        ),
      );
  }

  const lines = history.map((h) => {
    const tag = h.date === todayStr ? "（今日）" : "";
    return `\`${fmtDate(h.date)}\`${tag}　${h.price.toLocaleString()} 幣　${trendLabel(h.price, base)}`;
  });

  return new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${def.emoji} ${def.name} 價格走勢\n基礎價 **${base.toLocaleString()}** 幣　近 ${history.length} 天`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`${sparkline(history.map((h) => h.price))}\n${lines.join("\n")}`),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("-# 行情每日 00:00 更新（台北時間）"),
    );
}

// ── 單一農產品近 7 天走勢 ────────────────────────────────────────────────────
async function renderCropTrend(client: Client, cropKey: string) {
  const def = cropDefs[cropKey];
  if (!def) return null;

  const history = await orePriceEngine.getCropPriceHistory(client, cropKey, 7);

  const today = await orePriceEngine.getDailyCropPrices(client);
  const todayStr = today.date;
  const todayPrice = today.prices?.[cropKey];
  if (typeof todayPrice === "number" && !history.some((h) => h.date === todayStr)) {
    history.push({ date: todayStr, price: todayPrice });
  }

  const base = orePriceEngine.cropBasePrice(cropKey);
  if (!history.length) {
    return new ContainerBuilder()
      .setAccentColor(0xe67e22)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${def.emoji} ${def.name} 價格走勢\n基礎價 **${base.toLocaleString()}** 幣\n\n尚無歷史行情紀錄，明天起會逐日累積 📈`,
        ),
      );
  }

  const lines = history.map((h) => {
    const tag = h.date === todayStr ? "（今日）" : "";
    return `\`${fmtDate(h.date)}\`${tag}　${h.price.toLocaleString()} 幣　${trendLabel(h.price, base)}`;
  });

  return new ContainerBuilder()
    .setAccentColor(0xe67e22)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${def.emoji} ${def.name} 價格走勢\n基礎價 **${base.toLocaleString()}** 幣　近 ${history.length} 天`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`${sparkline(history.map((h) => h.price))}\n${lines.join("\n")}`),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("-# 行情每日 00:00 更新（台北時間）"),
    );
}

// ── 今日全礦石 + 全魚類 + 全農產品行情 ───────────────────────────────────────
async function renderToday(client: Client) {
  const [oreMarket, fishMarket, cropMarket] = await Promise.all([
    orePriceEngine.getDailyPrices(client),
    orePriceEngine.getDailyFishPrices(client),
    orePriceEngine.getDailyCropPrices(client),
  ]);

  const oreLines = Object.entries(mining.ores)
    .filter(([, def]) => def.price)
    .map(([key, def]) => {
      const base = def.price || 0;
      const cur = typeof oreMarket.prices[key] === "number" ? oreMarket.prices[key] : base;
      return `${def.emoji || "⛏️"} ${def.name}　${base.toLocaleString()} → **${cur.toLocaleString()}** 幣　${trendLabel(cur, base)}`;
    });

  const fishLines = Object.entries(fishing?.fish || {}).map(([key, def]) => {
    const base = def.price || 0;
    const cur = typeof fishMarket.prices[key] === "number" ? fishMarket.prices[key] : base;
    return `${def.emoji} ${def.name}　${base.toLocaleString()} → **${cur.toLocaleString()}** 幣　${trendLabel(cur, base)}`;
  });

  const cropLines = Object.entries(farming?.crops || {}).map(([key, def]) => {
    const base = orePriceEngine.cropBasePrice(key);
    const cur = typeof cropMarket.prices[key] === "number" ? cropMarket.prices[key] : base;
    return `${def.emoji} ${def.name}　${base.toLocaleString()} → **${cur.toLocaleString()}** 幣　${trendLabel(cur, base)}`;
  });

  const container = new ContainerBuilder()
    .setAccentColor(0xf1c40f)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 📊 今日行情 — ${fmtDate(oreMarket.date)}`),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**⛏️ 礦石**\n${oreLines.join("\n")}`),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**🐟 魚類**\n${fishLines.join("\n")}`),
    );

  if (cropLines.length > 0) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**🌾 農產品**\n${cropLines.join("\n")}`),
      );
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 明日行情將於 00:00 更新　·　/行情 [物品] 看走勢",
    ),
  );
  return container;
}

const command: BibiCommand = {
  channelBuckets: ["mining", "marketplace"],
  data: new SlashCommandBuilder()
    .setName("行情")
    .setDescription("查看今日礦石、魚類與農產品收購價，或查看近 7 天走勢 📊")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName("物品")
        .setDescription("查看特定礦石或魚類近 7 天走勢，不選則顯示今日全部行情")
        .setRequired(false)
        .addChoices(...itemChoices()),
    ),

  run: async (client, interaction) => {
    await interaction.deferReply();

    try {
      if (!mining?.enabled || !mining?.oreMarket?.enabled) {
        return interaction.editReply("🔧 行情系統尚未啟動！");
      }

      const itemArg = interaction.options.getString("物品");

      let container;
      if (!itemArg) {
        container = await renderToday(client);
      } else {
        const [itemType, itemKey] = itemArg.split(":");
        if (itemType === "fish") {
          container = await renderFishTrend(client, itemKey);
          if (!container) return interaction.editReply("❌ 找不到這種魚。");
        } else if (itemType === "crop") {
          container = await renderCropTrend(client, itemKey);
          if (!container) return interaction.editReply("❌ 找不到這種農產品。");
        } else {
          container = await renderOreTrend(client, itemKey);
          if (!container) return interaction.editReply("❌ 找不到這種礦石。");
        }
      }

      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch (error) {
      logger.error(`/行情:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 查詢行情失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
