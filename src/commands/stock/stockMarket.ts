// /股市 — 整合股票買/賣/走勢/配息/報價的子指令。
//
// 「報價」子指令會顯示一個互動面板:
//   - 列出所有上市股票的當前報價
//   - 用下拉選單選個股後,跳出「買入 / 賣出 / 走勢」按鈕
//   - 買入 / 賣出 → 開啟 Modal 輸入股數 → 直接成交
//   - 走勢 → 在面板上附上走勢圖,並提供 1d / 1w / 1m 切換鈕
//
// 這樣使用者不需要再手動輸入股票代號,點按鈕就能完成買賣。

import "colors";
import {
  SlashCommandBuilder,
  InteractionContextType,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder,
  MessageFlags,
} from "discord.js";

import { stockSystem } from "../../config";
import { MONEY_EMOJI } from "../../constants/coin";
import { checkServerTenure } from "../../features/economy/eligibility";
import {
  buyMarket,
  sellMarket,
  isMarketOpen,
} from "../../features/stock/tradeService";
import triggerService = require("../../features/stock/triggerService");
import insiderService = require("../../features/stock/insiderService");
import portfolioService = require("../../features/stock/portfolioService");
import shortService = require("../../features/stock/shortService");
import leaderboardService = require("../../features/stock/leaderboardService");
import {
  buildHallContainer,
  hallButtonRow,
} from "../../features/stock/stockKingView";
import { plainifyUserMentions } from "../../utils/plainifyUserMentions";
import { buildChartContainer } from "../../features/stock/chartView";
import { respondSymbolOptions } from "../../features/stock/symbolOptions";
import type { SymbolMode } from "../../features/stock/symbolOptions";
import { resolveSymbol } from "../../features/stock/symbolInput";
import type { StockBrief } from "../../features/stock/symbolInput";
import { getDailyVolume, invalidate as invalidateVolume } from "../../features/stock/volumeService";
import {
  buildStockHoldingsView,
} from "../../features/profile/views/stockHoldings";
import { displayNameOf } from "../../utils/memberRoles";
import type { DailyVolume } from "../../features/stock/volumeService";
import type { Filter } from "mongodb";
import type { StockTransactionDoc } from "../../types/db";
import type { BibiCommand } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";

const DIVIDEND_PERIOD_MS: Record<string, number> = {
  "1m": 30 * 24 * 60 * 60 * 1000,
  "3m": 90 * 24 * 60 * 60 * 1000,
};

const TRADE_PERIOD_MS: Record<string, number> = {
  "1w": 7 * 24 * 60 * 60 * 1000,
  "1m": 30 * 24 * 60 * 60 * 1000,
  "3m": 90 * 24 * 60 * 60 * 1000,
};

const TRADE_PERIOD_LABEL: Record<string, string> = {
  "1w": "近 7 天",
  "1m": "近 30 天",
  "3m": "近 90 天",
};

const QUOTE_PANEL_TIMEOUT_MS = 5 * 60 * 1000;
const QUOTE_SELECT_LIMIT = 25;

// 股票代號選單走 autocomplete 讀 DB(見 features/stock/symbolOptions.js);
// 各子指令要列的清單不同,這裡只做 子指令 → 清單來源 的對應。
const SYMBOL_AUTOCOMPLETE_MODE: Record<string, SymbolMode> = {
  買: "tradable",
  賣: "holding",
  走勢: "all",
  紀錄: "all",
  融券: "tradable",
  回補: "short",
  停損停利: "holding",
  內線: "tradable",
};

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("股市")
    .setDescription("股票市場:買賣、走勢、配息 📈")
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) =>
      s
        .setName("買")
        .setDescription("以市價買入股票 🟢")
        .addStringOption((o) =>
          o
            .setName("股票代號")
            .setDescription("從下拉選單選擇上市股票")
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addIntegerOption((o) =>
          o
            .setName("數量")
            .setDescription("買入股數")
            .setRequired(true)
            .setMinValue(1)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("賣")
        .setDescription("以市價賣出股票 🔴")
        .addStringOption((o) =>
          o
            .setName("股票代號")
            .setDescription("從下拉選單選擇上市股票")
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((o) =>
          o
            .setName("數量")
            .setDescription("股數,或填 all 全部賣出")
            .setRequired(true)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("走勢")
        .setDescription("查看單一股票的歷史走勢 📜")
        .addStringOption((o) =>
          o
            .setName("股票代號")
            .setDescription("從下拉選單選擇上市股票")
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((o) =>
          o
            .setName("期間")
            .setDescription("查詢期間(預設 1w)")
            .addChoices(
              { name: "近 24 小時", value: "1d" },
              { name: "近 7 天", value: "1w" },
              { name: "近 30 天", value: "1m" }
            )
            .setRequired(false)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("配息")
        .setDescription("查詢自己過去領到的股息明細 💰")
        .addStringOption((o) =>
          o
            .setName("期間")
            .setDescription("查詢期間(預設 1m)")
            .addChoices(
              { name: "近 30 天", value: "1m" },
              { name: "近 90 天", value: "3m" }
            )
            .setRequired(false)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("紀錄")
        .setDescription("查詢自己過去的股票買賣成交紀錄 📒")
        .addStringOption((o) =>
          o
            .setName("期間")
            .setDescription("查詢期間(預設 1m)")
            .addChoices(
              { name: "近 7 天", value: "1w" },
              { name: "近 30 天", value: "1m" },
              { name: "近 90 天", value: "3m" }
            )
            .setRequired(false)
        )
        .addStringOption((o) =>
          o
            .setName("股票代號")
            .setDescription("只看單一股票(預設全部)")
            .setRequired(false)
            .setAutocomplete(true)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("報價")
        .setDescription("打開互動報價面板,用按鈕直接買賣 📊")
    )
    .addSubcommand((s) =>
      s
        .setName("融券")
        .setDescription("借股做空:看跌先高賣、跌了低買回賺價差 📉")
        .addStringOption((o) =>
          o
            .setName("股票代號")
            .setDescription("要放空的股票")
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addIntegerOption((o) =>
          o
            .setName("數量")
            .setDescription("放空股數(需凍結等額保證金)")
            .setRequired(true)
            .setMinValue(1)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("回補")
        .setDescription("買回股票平掉融券部位、結算損益 🔄")
        .addStringOption((o) =>
          o
            .setName("股票代號")
            .setDescription("要回補的股票")
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((o) =>
          o
            .setName("數量")
            .setDescription("股數,或填 all 全部回補")
            .setRequired(true)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("持股")
        .setDescription("查看自己的持股、損益與一鍵賣出 💼")
    )
    .addSubcommand((s) =>
      s
        .setName("排行")
        .setDescription("已實現損益操盤手排行榜 🏆")
        .addStringOption((o) =>
          o
            .setName("期間")
            .setDescription("排行期間(預設本週)")
            .addChoices(
              { name: "本週", value: "week" },
              { name: "近 30 天", value: "1m" },
              { name: "近 90 天", value: "3m" }
            )
            .setRequired(false)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("名人堂")
        .setDescription("歷屆 📊 最強操盤手頒發紀錄 🏛️")
    )
    .addSubcommand((s) =>
      s
        .setName("停損停利")
        .setDescription("設定股票自動停損 / 停利價（命中時開盤掃描會全倉自動賣出）🔔")
        .addStringOption((o) =>
          o
            .setName("股票代號")
            .setDescription("要設定的股票")
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addNumberOption((o) =>
          o
            .setName("停損價")
            .setDescription("跌到此價自動賣出（須低於現價，留 1% 緩衝）；填 0 取消停損")
            .setRequired(false)
            .setMinValue(0)
        )
        .addNumberOption((o) =>
          o
            .setName("停利價")
            .setDescription("漲到此價自動賣出（須高於現價，留 1% 緩衝）；填 0 取消停利")
            .setRequired(false)
            .setMinValue(0)
        )
    )
    .addSubcommand((s) =>
      s
        .setName("內線")
        .setDescription("花錢買一則私密內線快訊（有機率是假消息）🕵️")
        .addStringOption((o) =>
          o
            .setName("等級")
            .setDescription("情報等級：越貴越可靠")
            .setRequired(true)
            .addChoices(
              { name: "一般線報（便宜・假消息率高）", value: "normal" },
              { name: "高級內線（貴・假消息率低）", value: "premium" }
            )
        )
        .addStringOption((o) =>
          o
            .setName("股票代號")
            .setDescription("指定探聽的股票（預設隨機）")
            .setRequired(false)
            .setAutocomplete(true)
        )
    )
    .toJSON(),

  autocomplete: async (client, interaction) => {
    const mode = SYMBOL_AUTOCOMPLETE_MODE[interaction.options.getSubcommand()];
    if (!mode) return interaction.respond([]).catch(() => {});
    return respondSymbolOptions(client, interaction, mode);
  },

  run: async (client, interaction) => {
    const sub = interaction.options.getSubcommand();
    if (sub === "買") return runBuy(client, interaction);
    if (sub === "賣") return runSell(client, interaction);
    if (sub === "走勢") return runHistory(client, interaction);
    if (sub === "配息") return runDividends(client, interaction);
    if (sub === "紀錄") return runTradeHistory(client, interaction);
    if (sub === "報價") return runQuotePanel(client, interaction);
    if (sub === "持股") return runHoldings(client, interaction);
    if (sub === "停損停利") return runSetTriggers(client, interaction);
    if (sub === "融券") return runOpenShort(client, interaction);
    if (sub === "回補") return runCoverShort(client, interaction);
    if (sub === "排行") return runLeaderboard(client, interaction);
    if (sub === "名人堂") return runHallOfFame(client, interaction);
    if (sub === "內線") return runInsider(client, interaction);
  },
};

export = command;

// ─────────────────────── 股票代號輸入（含貼上整行） ───────────────────────
// 已 defer 的互動才可呼叫；解析失敗會直接回覆錯誤 Container 並回傳 null。
async function resolveSymbolOrReply(
  client: Client,
  interaction: ChatInputCommandInteraction,
  raw: string | null,
) {
  const result = await resolveSymbol(client, interaction.guildId as string, raw);
  if (result.ok) return result.symbol;
  await interaction.editReply({
    components: [buildSymbolErrorContainer(result)],
    flags: MessageFlags.IsComponentsV2,
  });
  return null;
}

type SymbolFailure = Extract<
  Awaited<ReturnType<typeof resolveSymbol>>,
  { ok: false }
>;

function buildSymbolErrorContainer(result: SymbolFailure) {
  const container = new ContainerBuilder().setAccentColor(0xe74c3c);

  if (result.reason === "ambiguous") {
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# ❌ 股票代號不明確：${result.input}`)
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          ["符合的股票有多支，請指定其中一支的代號：", ...symbolLines(result.candidates)].join("\n")
        )
      );
  } else {
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ❌ 找不到股票${result.input ? `：${result.input}` : ""}`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          result.listed.length > 0
            ? ["目前上市中的股票：", ...symbolLines(result.listed.slice(0, 12))].join("\n")
            : "目前沒有上市中的股票。"
        )
      );
  }

  return container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 代號、中文名、或直接貼上下拉選單那一行都可以（例：`NVPP`、`輝達丼`、`NVPP 輝達丼`）；輸入時等選單跳出來再點選最保險。"
    )
  );
}

function symbolLines(stocks: StockBrief[]) {
  return stocks.map((s) => `・\`${s.symbol}\` ${s.name}`);
}

// ──────────────────────────── /股市 排行 ────────────────────────────
async function runLeaderboard(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockTransactionsCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const guildId = interaction.guildId as string;
    const period = interaction.options.getString("期間") || "week";
    let window;
    let periodLabel;
    if (period === "1m") {
      window = leaderboardService.rollingWindow(30);
      periodLabel = "近 30 天";
    } else if (period === "3m") {
      window = leaderboardService.rollingWindow(90);
      periodLabel = "近 90 天";
    } else {
      window = leaderboardService.currentWeekWindow();
      periodLabel = "本週";
    }

    const ranking = await leaderboardService.rankByWindow(client, guildId, {
      ...window,
      limit: 10,
    });
    if (ranking.length === 0) {
      return interaction.editReply(`📭 ${periodLabel}尚無已實現損益紀錄，快用 \`/股市\` 開張！`);
    }

    const medals = ["🥇", "🥈", "🥉"];
    const guild = interaction.guild;
    const lines = ranking.map((r, i) => {
      const rank = i < 3 ? medals[i] : `\`${String(i + 1).padStart(2, " ")}\``;
      const name = plainifyUserMentions(guild, `<@${r.userId}>`);
      const sign = r.pnl >= 0 ? "+" : "";
      const emoji = r.pnl >= 0 ? "📈" : "📉";
      return `${rank} ${name}\n　${emoji} 已實現損益 **${sign}${r.pnl.toLocaleString()}**（${r.trades} 筆）`;
    });

    const me = await leaderboardService.myWindowStats(
      client,
      guildId,
      interaction.user.id,
      window
    );
    const myLine = me
      ? `你${periodLabel}已實現損益：**${me.pnl >= 0 ? "+" : ""}${me.pnl.toLocaleString()}**（${me.trades} 筆・第 ${me.rank} 名）`
      : `你${periodLabel}還沒有已實現損益紀錄，賣出或回補後才會計入。`;

    const container = new ContainerBuilder()
      .setAccentColor(0xf1c40f)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# 🏆 操盤手排行榜｜${periodLabel}`)
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(lines.join("\n"))
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(myLine))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 已實現損益只計賣出與融券回補；本週冠軍每週一頒發 📊 最強操盤手稱號"
        )
      )
      .addActionRowComponents(hallButtonRow());

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 排行 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 查詢失敗,請稍後再試。").catch(() => {});
  }
}

// ─────────────────────────── /股市 名人堂 ───────────────────────────
async function runHallOfFame(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockKingHistoryCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const container = await buildHallContainer(client, {
      guildId: interaction.guildId as string,
      viewerId: interaction.user.id,
    });
    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    console.log(`[STOCK] /股市 名人堂 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 查詢失敗,請稍後再試。").catch(() => {});
  }
}

// ──────────────────────────── /股市 內線 ────────────────────────────
async function runInsider(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!stockSystem?.insider?.enabled) {
      return interaction.editReply("🔒 內線情報暫未開放。");
    }
    const tenure = checkServerTenure(interaction.member);
    if (!tenure.ok) return interaction.editReply(tenure.message);

    const grade = interaction.options.getString("等級", true);
    const symbolOpt = interaction.options.getString("股票代號");
    let symbol: string | null = null;
    if (symbolOpt) {
      symbol = await resolveSymbolOrReply(client, interaction, symbolOpt);
      if (!symbol) return;
    }

    const result = await insiderService.buyTip(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      username: displayNameOf(interaction.member, interaction.user.username),
      member: interaction.member,
      symbol,
      grade,
    });
    if (!result.ok) return interaction.editReply(result.message);

    const dirLabel = result.up ? "看漲 📈" : "看跌 📉";
    const container = new ContainerBuilder()
      .setAccentColor(result.up ? 0x2ecc71 : 0xe74c3c)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# 🕵️ 內線快訊｜${result.gradeLabel}`)
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**\`${result.symbol}\` ${result.name}**（現價 ${result.price.toFixed(1)}）\n消息面研判：短線 **${dirLabel}**`
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# ${result.flavor}・情報費 ${result.cost.toLocaleString()}・今日剩 ${result.remaining} 則`
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# ⚠️ 內線有風險，快訊有機率為假消息，請自行判斷"
        )
      );

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 內線 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 探聽失敗,請稍後再試。").catch(() => {});
  }
}

// ──────────────────────────── /股市 停損停利 ────────────────────────────
// 停損 / 停利填錯的錯誤訊息：現價、你填的價、可接受區間、以及「其實該填哪一欄」都要寫出來。
/** 錯誤文案要用到的欄位；每個 reason 只會用到其中幾個 */
interface TriggerErrorInfo {
  stockLabel: string;
  price: string;
  value: string;
  maxStop: string;
  minTake: string;
}

const TRIGGER_ERROR_TEXT: Record<
  string,
  (i: TriggerErrorInfo) => { title: string; body: string[]; hint: string }
> = {
  stop_above_price: (i: TriggerErrorInfo) => ({
    title: "❌ 停損價不能高於現價",
    body: [
      `${i.stockLabel}　現價 **${i.price}**`,
      `你填的停損價：**${i.value}**（比現價高，一設定就會立刻全倉賣出）`,
      `停損價要填 **${i.maxStop} 以下**（跌到才賣）`,
    ],
    hint: `-# 想在「漲到 ${i.value}」時賣出的話，這個數字要填在 **停利價** 欄位。`,
  }),
  stop_too_close: (i: TriggerErrorInfo) => ({
    title: "❌ 停損價太靠近現價",
    body: [
      `${i.stockLabel}　現價 **${i.price}**`,
      `你填的停損價：**${i.value}**`,
      `停損價要填 **${i.maxStop} 以下**（距現價至少 1%）`,
    ],
    hint: "-# 留 1% 緩衝，才不會被正常抖動立刻掃出場。",
  }),
  take_below_price: (i: TriggerErrorInfo) => ({
    title: "❌ 停利價不能低於現價",
    body: [
      `${i.stockLabel}　現價 **${i.price}**`,
      `你填的停利價：**${i.value}**（比現價低，一設定就會立刻全倉賣出）`,
      `停利價要填 **${i.minTake} 以上**（漲到才賣）`,
    ],
    hint: `-# 想在「跌到 ${i.value}」時停損的話，這個數字要填在 **停損價** 欄位。`,
  }),
  take_too_close: (i: TriggerErrorInfo) => ({
    title: "❌ 停利價太靠近現價",
    body: [
      `${i.stockLabel}　現價 **${i.price}**`,
      `你填的停利價：**${i.value}**`,
      `停利價要填 **${i.minTake} 以上**（距現價至少 1%）`,
    ],
    hint: "-# 留 1% 緩衝，才不會被正常抖動立刻掃出場。",
  }),
  bad_stop_loss: () => ({
    title: "❌ 停損價格式不對",
    body: ["停損價要填大於 0 的數字。"],
    hint: "-# 填 `0` 代表取消原本的停損設定。",
  }),
  bad_take_profit: () => ({
    title: "❌ 停利價格式不對",
    body: ["停利價要填大於 0 的數字。"],
    hint: "-# 填 `0` 代表取消原本的停利設定。",
  }),
  no_position: (i: TriggerErrorInfo) => ({
    title: "❌ 你沒有持有這支股票",
    body: [`${i.stockLabel}　目前持股 **0 股**`, "沒有持股就沒有東西可以自動賣出，設定不了停損 / 停利。"],
    hint: "-# 先用 `/股市 買` 建倉，或用 `/股市 持股` 看看自己手上有哪些股票。",
  }),
  no_symbol: (i: TriggerErrorInfo) => ({
    title: "❌ 這支股票已下市",
    body: [`${i.stockLabel} 目前不在上市清單中，無法設定停損 / 停利。`],
    hint: "-# 用 `/股市 報價` 看目前還在交易的股票。",
  }),
};

// 兩處「沒有持股」只帶 reason + name，其餘欄位由 setTriggers 的失敗回傳補齊，
// 所以除了 reason 以外都是選填
interface TriggerFailure {
  reason: string;
  name?: string | null;
  currentPrice?: number | null;
  value?: number | null;
  maxStop?: number | null;
  minTake?: number | null;
}

function buildTriggerErrorContainer(symbol: string, result: TriggerFailure) {
  const price = result.currentPrice;
  const info = {
    stockLabel: result.name ? `**${result.name}（${symbol}）**` : `\`${symbol}\``,
    price: price != null ? price.toLocaleString() : "—",
    value: result.value != null ? result.value.toLocaleString() : "—",
    maxStop: result.maxStop != null ? (Math.floor(result.maxStop * 10) / 10).toLocaleString() : "—",
    minTake: result.minTake != null ? (Math.ceil(result.minTake * 10) / 10).toLocaleString() : "—",
  };
  const text = (TRIGGER_ERROR_TEXT[result.reason] || (() => ({
    title: "🔧 設定失敗",
    body: ["停損 / 停利設定沒有成功，請稍後再試。"],
    hint: "-# 一直失敗的話請呼叫舒舒。",
  })))(info);

  return new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${text.title}`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text.body.join("\n")))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text.hint));
}

async function runSetTriggers(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    const tenure = checkServerTenure(interaction.member);
    if (!tenure.ok) return interaction.editReply(tenure.message);

    const symbol = await resolveSymbolOrReply(
      client,
      interaction,
      interaction.options.getString("股票代號")
    );
    if (!symbol) return;
    const rawStop = interaction.options.getNumber("停損價");
    const rawTake = interaction.options.getNumber("停利價");

    if (rawStop == null && rawTake == null) {
      const market = await client.stockMarketCollection.findOne({
        guildId: interaction.guildId as string,
        symbol,
      });
      const position = await portfolioService.getPosition(
        client,
        interaction.user.id,
        interaction.guildId as string,
        symbol,
      );
      if (!position || position.shares <= 0) {
        return interaction.editReply({
          components: [
            buildTriggerErrorContainer(symbol, { reason: "no_position", name: market?.name }),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }
      const priceLabel = market ? market.currentPrice.toLocaleString() : "—";
      const stopLabel =
        position.stopLoss != null
          ? `**${position.stopLoss.toLocaleString()}**`
          : "未設定";
      const takeLabel =
        position.takeProfit != null
          ? `**${position.takeProfit.toLocaleString()}**`
          : "未設定";
      const lines = [
        `# 🔔 ${market?.name || symbol}（${symbol}）目前設定`,
        `現價：${priceLabel} ・ 持股 ${position.shares} 股`,
        `📉 停損價：${stopLabel}`,
        `📈 停利價：${takeLabel}`,
        `-# 要修改：再次執行 \`/股市 停損停利\` 並填入新價（填 0 可清除單一欄位）。`,
      ];
      return interaction.editReply(lines.join("\n"));
    }

    // 0 = 清除該欄
    const stopLoss = rawStop === 0 ? null : rawStop;
    const takeProfit = rawTake === 0 ? null : rawTake;

    if (stopLoss == null && takeProfit == null) {
      const position = await portfolioService.getPosition(
        client,
        interaction.user.id,
        interaction.guildId as string,
        symbol,
      );
      if (!position) {
        const market = await client.stockMarketCollection.findOne({
          guildId: interaction.guildId as string,
          symbol,
        });
        return interaction.editReply({
          components: [
            buildTriggerErrorContainer(symbol, { reason: "no_position", name: market?.name }),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }
      await triggerService.clearTriggers(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        symbol,
      });
      return interaction.editReply(`✅ 已清除 \`${symbol}\` 的停損 / 停利設定。`);
    }

    const result = await triggerService.setTriggers(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      symbol,
      stopLoss,
      takeProfit,
    });
    if (!result.ok) {
      return interaction.editReply({
        components: [buildTriggerErrorContainer(symbol, result)],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    const lines = [
      `# 🔔 停損 / 停利設定成功`,
      `**${result.name}（${result.symbol}）**　現價：${result.currentPrice.toLocaleString()}`,
      `📉 停損價：${result.stopLoss != null ? result.stopLoss.toLocaleString() : "未設定"}`,
      `📈 停利價：${result.takeProfit != null ? result.takeProfit.toLocaleString() : "未設定"}`,
      `-# 開盤時段每分鐘掃描一次，命中即全倉自動賣出 + 私訊通知；同股每 24 小時最多自動成交一次。`,
    ];
    return interaction.editReply(lines.join("\n"));
  } catch (err) {
    console.log(`[ERROR] /股市 停損停利:\n${err}\n${errStack(err)}`.red);
    return interaction.editReply("🔧 設定失敗，請呼叫舒舒！").catch(() => {});
  }
}

// ──────────────────────────── /股市 買 ────────────────────────────
async function runBuy(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockMarketCollection || !client.userCoinsCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const tenure = checkServerTenure(interaction.member);
    if (!tenure.ok) return interaction.editReply(tenure.message);

    if (!isMarketOpen()) {
      return interaction.editReply("🌙 目前非開盤時間(09:00–21:00 Asia/Taipei)。");
    }

    const symbol = await resolveSymbolOrReply(
      client,
      interaction,
      interaction.options.getString("股票代號")
    );
    if (!symbol) return;
    const shares = interaction.options.getInteger("數量", true);

    const result = await buyMarket(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      username: displayNameOf(interaction.member, interaction.user.username),
      member: interaction.member,
      symbol,
      shares,
    });

    if (!result.ok) return interaction.editReply(result.message);

    await interaction.editReply({
      components: [buildBuyResultContainer(result)],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 買 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 買入失敗,請稍後再試。").catch(() => {});
  }
}

type BuyResult = Extract<Awaited<ReturnType<typeof buyMarket>>, { ok: true }>;
type SellResult = Extract<Awaited<ReturnType<typeof sellMarket>>, { ok: true }>;
type ShortResult = Extract<Awaited<ReturnType<typeof shortService.openShort>>, { ok: true }>;
type CoverResult = Extract<Awaited<ReturnType<typeof shortService.coverShort>>, { ok: true }>;

function buildBuyResultContainer(result: BuyResult) {
  const c = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🟢 買入成交｜${result.symbol} ${result.name}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**成交價**\n**${result.price.toFixed(1)}** × ${result.shares} 股`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**本金**\n${result.totalCost.toLocaleString()}`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**手續費**\n${result.fee.toLocaleString()}`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**總扣款**\n**${result.totalOut.toLocaleString()}**`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**目前持有**\n${result.newShares} 股`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**平均成本**\n${result.newAvgCost.toFixed(2)}`
      )
    );


  return c
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**餘額**\n${result.balanceAfter.toLocaleString()}`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# <t:${Math.floor(Date.now() / 1000)}:R>`
      )
    );
}

// ──────────────────────────── /股市 賣 ────────────────────────────
async function runSell(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockMarketCollection || !client.userPortfolioCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const tenure = checkServerTenure(interaction.member);
    if (!tenure.ok) return interaction.editReply(tenure.message);

    if (!isMarketOpen()) {
      return interaction.editReply("🌙 目前非開盤時間(09:00–21:00 Asia/Taipei)。");
    }

    const symbol = await resolveSymbolOrReply(
      client,
      interaction,
      interaction.options.getString("股票代號")
    );
    if (!symbol) return;
    const rawAmount = interaction.options.getString("數量", true).trim().toLowerCase();
    let shares: number | "all";
    if (rawAmount === "all") {
      shares = "all";
    } else {
      shares = parseInt(rawAmount, 10);
      if (!Number.isInteger(shares) || shares <= 0) {
        return interaction.editReply("❌ 數量需為正整數或 `all`。");
      }
    }

    const result = await sellMarket(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      username: displayNameOf(interaction.member, interaction.user.username),
      member: interaction.member,
      symbol,
      shares,
    });
    if (!result.ok) return interaction.editReply(result.message);

    await interaction.editReply({
      components: [buildSellResultContainer(result)],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 賣 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 賣出失敗,請稍後再試。").catch(() => {});
  }
}

function buildSellResultContainer(result: SellResult) {
  const pnlSign = result.pnl >= 0 ? "+" : "";
  const pnlPct =
    result.avgCost > 0 ? ((result.price - result.avgCost) / result.avgCost) * 100 : 0;

  const taxParts: string[] = [];
  if (result.sellTax > 0) taxParts.push(`證交稅 ${result.sellTax.toLocaleString()}`);
  if (result.dayTradeTax > 0) taxParts.push(`當沖稅 ${result.dayTradeTax.toLocaleString()}`);
  const feeTaxContent =
    `**手續費 / 稅金**\n手續費 ${result.fee.toLocaleString()}` +
    (taxParts.length ? `・${taxParts.join("・")}` : "");

  const container = new ContainerBuilder()
    .setAccentColor(result.pnl >= 0 ? 0x2ecc71 : 0xe74c3c)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🔴 賣出成交｜${result.symbol} ${result.name}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**成交價**\n**${result.price.toFixed(1)}** × ${result.shares} 股`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**毛收入**\n${result.proceeds.toLocaleString()}`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(feeTaxContent)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**淨入帳**\n**${result.netProceeds.toLocaleString()}**`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**平均成本**\n${result.avgCost.toFixed(2)}`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**本筆損益**\n**${pnlSign}${result.pnl.toLocaleString()}**(${pnlSign}${pnlPct.toFixed(2)}%)`
      )
    );


  return container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**剩餘持股**\n${result.remainingShares} 股`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**餘額**\n${result.balanceAfter.toLocaleString()}`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# <t:${Math.floor(Date.now() / 1000)}:R>`
      )
    );
}

// ──────────────────────────── /股市 融券 ────────────────────────────
async function runOpenShort(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!stockSystem?.short?.enabled) return interaction.editReply("🔧 融券做空未開放。");
    if (!client.stockShortsCollection || !client.userCoinsCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const tenure = checkServerTenure(interaction.member);
    if (!tenure.ok) return interaction.editReply(tenure.message);
    if (!isMarketOpen()) {
      return interaction.editReply("🌙 目前非開盤時間(09:00–21:00 Asia/Taipei)。");
    }

    const symbol = await resolveSymbolOrReply(
      client,
      interaction,
      interaction.options.getString("股票代號")
    );
    if (!symbol) return;
    const shares = interaction.options.getInteger("數量", true);

    const result = await shortService.openShort(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      username: displayNameOf(interaction.member, interaction.user.username),
      member: interaction.member,
      symbol,
      shares,
    });
    if (!result.ok) return interaction.editReply(result.message);

    await interaction.editReply({
      components: [buildShortOpenContainer(result)],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 融券 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 融券失敗,請稍後再試。").catch(() => {});
  }
}

function buildShortOpenContainer(result: ShortResult) {
  const lossPct = stockSystem?.short?.forceCloseLossPct ?? 0.8;
  const callPrice = result.newAvgShort * (1 + lossPct);
  const c = new ContainerBuilder()
    .setAccentColor(0xe67e22)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 📉 融券放空｜${result.symbol} ${result.name}`)
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**放空價**\n**${result.price.toFixed(1)}** × ${result.shares} 股`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**凍結保證金**\n${result.collateral.toLocaleString()}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**手續費**\n${result.fee.toLocaleString()}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**目前放空**\n${result.newShares} 股`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**放空均價**\n${result.newAvgShort.toFixed(2)}`)
    );

  if (result.expiresAt) {
    c.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**到期強制收盤**\n<t:${Math.floor(result.expiresAt.getTime() / 1000)}:R>`
      )
    );
  }

  const expiryNote = result.expiresAt
    ? `；持有滿 **${result.maxHoldDays} 天**（<t:${Math.floor(result.expiresAt.getTime() / 1000)}:R>）未回補會被強制收盤`
    : "";
  return c
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**餘額**\n${result.balanceAfter.toLocaleString()}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 跌了用 \`/股市 回補\` 賺價差；漲到約 **${callPrice.toFixed(1)}**（+${(lossPct * 100).toFixed(0)}%）會被強制斷頭${expiryNote}。`
      )
    );
}

// ──────────────────────────── /股市 回補 ────────────────────────────
async function runCoverShort(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockShortsCollection) return interaction.editReply("🔧 股市系統尚未就緒。");
    const tenure = checkServerTenure(interaction.member);
    if (!tenure.ok) return interaction.editReply(tenure.message);
    if (!isMarketOpen()) {
      return interaction.editReply("🌙 目前非開盤時間(09:00–21:00 Asia/Taipei)。");
    }

    const symbol = await resolveSymbolOrReply(
      client,
      interaction,
      interaction.options.getString("股票代號")
    );
    if (!symbol) return;
    const rawAmount = interaction.options.getString("數量", true).trim().toLowerCase();
    let shares: number | "all";
    if (rawAmount === "all") {
      shares = "all";
    } else {
      shares = parseInt(rawAmount, 10);
      if (!Number.isInteger(shares) || shares <= 0) {
        return interaction.editReply("❌ 數量需為正整數或 `all`。");
      }
    }

    const result = await shortService.coverShort(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      username: displayNameOf(interaction.member, interaction.user.username),
      member: interaction.member,
      symbol,
      shares,
    });
    if (!result.ok) return interaction.editReply(result.message);

    await interaction.editReply({
      components: [buildShortCoverContainer(result)],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 回補 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 回補失敗,請稍後再試。").catch(() => {});
  }
}

function buildShortCoverContainer(result: CoverResult) {
  const pnlSign = result.pnl >= 0 ? "+" : "";
  const pnlPct =
    result.avgShort > 0 ? ((result.avgShort - result.coverPrice) / result.avgShort) * 100 : 0;

  const c = new ContainerBuilder()
    .setAccentColor(result.pnl >= 0 ? 0x2ecc71 : 0xe74c3c)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🔄 融券回補｜${result.symbol} ${result.name}`)
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**回補價**\n**${result.coverPrice.toFixed(1)}** × ${result.shares} 股`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**放空均價**\n${result.avgShort.toFixed(2)}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**手續費**\n${result.fee.toLocaleString()}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**本筆損益**\n**${pnlSign}${result.pnl.toLocaleString()}**(${pnlSign}${pnlPct.toFixed(2)}%)`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**結算入帳**\n**${result.settlement.toLocaleString()}**`)
    );

  return c
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**剩餘放空**\n${result.remainingShares} 股`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**餘額**\n${result.balanceAfter.toLocaleString()}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# <t:${Math.floor(Date.now() / 1000)}:R>`)
    );
}

// ──────────────────────────── /股市 走勢 ────────────────────────────
async function runHistory(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockMarketCollection || !client.stockPricesCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const guildId = interaction.guildId as string;
    const symbol = await resolveSymbolOrReply(
      client,
      interaction,
      interaction.options.getString("股票代號")
    );
    if (!symbol) return;
    const period = interaction.options.getString("期間") || "1w";

    const { container, attachment } = await buildChartContainer(client, {
      guildId,
      symbol,
      period,
    });
    if (!container) {
      return interaction.editReply(attachment); // 此時 attachment 是錯誤訊息字串
    }

    await interaction.editReply({
      components: [container],
      files: attachment ? [attachment] : [],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 走勢 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 查詢失敗,請稍後再試。").catch(() => {});
  }
}

// ──────────────────────────── /股市 配息 ────────────────────────────
async function runDividends(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockTransactionsCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const userId = interaction.user.id;
    const guildId = interaction.guildId as string;
    const period = interaction.options.getString("期間") || "1m";
    const periodMs = DIVIDEND_PERIOD_MS[period] || DIVIDEND_PERIOD_MS["1m"];
    const since = new Date(Date.now() - periodMs);

    const rows = await client.stockTransactionsCollection
      .find({ userId, guildId, side: "dividend", timestamp: { $gte: since } })
      .sort({ timestamp: -1 })
      .toArray();

    if (rows.length === 0) {
      return interaction.editReply(`📭 你在所選期間內沒有配息紀錄。`);
    }

    const bySymbol = new Map();
    let grandTotal = 0;
    for (const r of rows) {
      let agg = bySymbol.get(r.symbol);
      if (!agg) {
        agg = {
          symbol: r.symbol,
          count: 0,
          total: 0,
          lastShares: r.shares,
          lastAt: r.timestamp,
        };
        bySymbol.set(r.symbol, agg);
      }
      agg.count += 1;
      agg.total += r.payout || 0;
      grandTotal += r.payout || 0;
    }

    const symbols = [...bySymbol.keys()];
    let nameBySymbol = new Map();
    if (client.stockMarketCollection) {
      const markets = await client.stockMarketCollection
        .find({ guildId, symbol: { $in: symbols } })
        .toArray();
      nameBySymbol = new Map(markets.map((m) => [m.symbol, m.name]));
    }

    const summaryLines = [...bySymbol.values()]
      .sort((a, b) => b.total - a.total)
      .map((s) => {
        const name = nameBySymbol.get(s.symbol) || "";
        return `\`${s.symbol}\` ${name}　×${s.count} 次　**${s.total.toLocaleString()}** credits`;
      });

    const recentLines = rows.slice(0, 10).map((r) => {
      const ts = new Date(r.timestamp);
      const date = `${ts.getMonth() + 1}/${ts.getDate()}`;
      const name = nameBySymbol.get(r.symbol) || "";
      return `\`${date}\`　\`${r.symbol}\` ${name}　持股 ${r.shares}　+**${(r.payout || 0).toLocaleString()}**`;
    });

    const periodLabel = period === "3m" ? "近 90 天" : "近 30 天";

    const container = new ContainerBuilder()
      .setAccentColor(0x2ecc71)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${MONEY_EMOJI} ${displayNameOf(interaction.member, interaction.user.username)} 的配息紀錄\n${summaryLines.join("\n")}`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**期間**\n${periodLabel}`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**派息次數**\n${rows.length}`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**合計入帳**\n**${grandTotal.toLocaleString()}** credits`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**最近明細**\n${recentLines.join("\n") || "—"}`
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 配息紀錄保留 90 天 ・ <t:${Math.floor(Date.now() / 1000)}:R>`
        )
      );

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 配息 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 查詢失敗,請稍後再試。").catch(() => {});
  }
}

// ──────────────────────────── /股市 紀錄 ────────────────────────────
async function runTradeHistory(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockTransactionsCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const userId = interaction.user.id;
    const guildId = interaction.guildId as string;
    const period = interaction.options.getString("期間") || "1m";
    const periodMs = TRADE_PERIOD_MS[period] || TRADE_PERIOD_MS["1m"];
    const since = new Date(Date.now() - periodMs);

    const filterSymbol = interaction.options.getString("股票代號");
    const query: Filter<StockTransactionDoc> = {
      userId,
      guildId,
      side: { $in: ["buy", "sell"] },
      timestamp: { $gte: since },
    };
    let onlySymbol: string | null = null;
    if (filterSymbol) {
      onlySymbol = await resolveSymbolOrReply(client, interaction, filterSymbol);
      if (!onlySymbol) return;
      query.symbol = onlySymbol;
    }

    const rows = await client.stockTransactionsCollection
      .find(query)
      .sort({ timestamp: -1 })
      .toArray();

    if (rows.length === 0) {
      return interaction.editReply(
        onlySymbol
          ? `📭 你在所選期間內沒有 \`${onlySymbol}\` 的買賣紀錄。`
          : `📭 你在所選期間內沒有買賣紀錄。`
      );
    }

    // 統計買 / 賣與已實現損益
    let buyCount = 0;
    let sellCount = 0;
    let buyShares = 0;
    let sellShares = 0;
    let buyAmount = 0; // 含手續費總支出
    let sellAmount = 0; // 扣手續費 + 稅金後淨入帳
    let totalFee = 0;
    let totalTax = 0;
    let realizedPnl = 0;
    for (const r of rows) {
      totalFee += r.fee || 0;
      if (r.side === "buy") {
        buyCount += 1;
        buyShares += r.shares || 0;
        buyAmount += r.totalCost != null ? r.totalCost + (r.fee || 0) : 0;
      } else {
        sellCount += 1;
        sellShares += r.shares || 0;
        const tax = (r.sellTax || 0) + (r.dayTradeTax || 0);
        totalTax += tax;
        sellAmount += (r.proceeds || 0) - (r.fee || 0) - tax;
        realizedPnl += r.pnl || 0;
      }
    }

    // 撈股票名稱
    const symbols = [...new Set(rows.map((r) => r.symbol))];
    let nameBySymbol = new Map();
    if (client.stockMarketCollection) {
      const markets = await client.stockMarketCollection
        .find({ guildId, symbol: { $in: symbols } })
        .toArray();
      nameBySymbol = new Map(markets.map((m) => [m.symbol, m.name]));
    }

    const recentLines = rows.slice(0, 15).map((r) => {
      const ts = new Date(r.timestamp);
      const date = `${ts.getMonth() + 1}/${ts.getDate()}`;
      const name = nameBySymbol.get(r.symbol) || "";
      const price = (r.price || 0).toFixed(1);
      if (r.side === "buy") {
        return `\`${date}\`　🟢 買　\`${r.symbol}\` ${name}　${r.shares} 股 @ ${price}`;
      }
      const pnl = r.pnl || 0;
      const pnlSign = pnl >= 0 ? "+" : "";
      return `\`${date}\`　🔴 賣　\`${r.symbol}\` ${name}　${r.shares} 股 @ ${price}　**${pnlSign}${pnl.toLocaleString()}**`;
    });

    const pnlSign = realizedPnl >= 0 ? "+" : "";
    const titleSuffix = onlySymbol ? `｜${onlySymbol}` : "";

    const container = new ContainerBuilder()
      .setAccentColor(realizedPnl >= 0 ? 0x2ecc71 : 0xe74c3c)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 📒 ${displayNameOf(interaction.member, interaction.user.username)} 的買賣紀錄${titleSuffix}`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**期間**\n${TRADE_PERIOD_LABEL[period] || "近 30 天"}`
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**買入**\n${buyCount} 筆 ・ ${buyShares} 股\n支出 ${buyAmount.toLocaleString()}`
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**賣出**\n${sellCount} 筆 ・ ${sellShares} 股\n淨入帳 ${sellAmount.toLocaleString()}`
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**手續費 / 稅金合計**\n手續費 ${totalFee.toLocaleString()}${totalTax > 0 ? `・稅金 ${totalTax.toLocaleString()}` : ""}`
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**已實現損益**\n**${pnlSign}${realizedPnl.toLocaleString()}** credits`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**最近成交**\n${recentLines.join("\n") || "—"}`
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 買賣紀錄保留 90 天 ・ 已實現損益僅計算賣出 ・ <t:${Math.floor(Date.now() / 1000)}:R>`
        )
      );

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 紀錄 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 查詢失敗,請稍後再試。").catch(() => {});
  }
}

// ──────────────────────────── /股市 持股 ────────────────────────────
async function runHoldings(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.userPortfolioCollection || !client.stockMarketCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }

    const view = await buildStockHoldingsView(client, {
      target: interaction.user,
      member: interaction.member,
      guildId: interaction.guildId as string,
    });

    if (!view.components || view.components.length === 0) {
      return interaction.editReply(view.content || "📭 目前沒有任何持股。");
    }

    await interaction.editReply({
      components: view.components,
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[STOCK] /股市 持股 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 查詢持股失敗,請稍後再試。").catch(() => {});
  }
}

// ──────────────────────────── /股市 報價 ────────────────────────────
// 互動式報價面板:用下拉選單 + 按鈕操作買 / 賣 / 看走勢,不需要再手動輸入股票代號。
async function runQuotePanel(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (!stockSystem?.enabled) return interaction.editReply("🔧 股市系統未啟用。");
    if (!client.stockMarketCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }

    const guildId = interaction.guildId as string;
    let stocks = await fetchListedStocks(client, guildId);
    if (stocks.length === 0) {
      return interaction.editReply("📭 目前沒有任何上市股票。");
    }

    let selected: string | null = null; // 當前選中的 symbol
    let volumeBySymbol = await fetchDailyVolumeMap(client, guildId, stocks);

    // 價格每分鐘 tick、下市補位隨時可能換股，面板卻活 5 分鐘：每次互動都重讀現役
    // 股票，不然玩家看到的是開面板當下的舊價、甚至已經下市的股票。
    const refresh = async () => {
      stocks = await fetchListedStocks(client, guildId);
      if (selected && !stocks.some((s) => s.symbol === selected)) selected = null;
      volumeBySymbol = await fetchDailyVolumeMap(client, guildId, stocks);
    };

    const buildComponents = (disabled = false) => {
      const select = new StringSelectMenuBuilder()
        .setCustomId("stkq_pick")
        .setPlaceholder("選擇要操作的股票")
        .setDisabled(disabled)
        .addOptions(
          stocks.slice(0, QUOTE_SELECT_LIMIT).map((s) => ({
            label: `${s.symbol} ${s.name}`,
            description: `當前 ${(s.currentPrice || 0).toFixed(1)}`,
            value: s.symbol,
            default: selected === s.symbol,
          }))
        );

      const noPick = !selected;
      const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId("stkq_buy")
          .setLabel("🟢 買入")
          .setStyle(ButtonStyle.Success)
          .setDisabled(disabled || noPick),
        new ButtonBuilder()
          .setCustomId("stkq_sell")
          .setLabel("🔴 賣出")
          .setStyle(ButtonStyle.Danger)
          .setDisabled(disabled || noPick),
        new ButtonBuilder()
          .setCustomId("stkq_chart_1d")
          .setLabel("📜 1d")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(disabled || noPick),
        new ButtonBuilder()
          .setCustomId("stkq_chart_1w")
          .setLabel("📜 1w")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(disabled || noPick),
        new ButtonBuilder()
          .setCustomId("stkq_chart_1m")
          .setLabel("📜 1m")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(disabled || noPick)
      );

      const utility = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId("stkq_refresh")
          .setLabel("🔄 更新報價")
          .setStyle(ButtonStyle.Primary)
          .setDisabled(disabled)
      );

      return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select), buttons, utility];
    };

    const message = await interaction.editReply({
      content: "",
      embeds: [buildPanelEmbed(stocks, selected, { volumeBySymbol })],
      components: buildComponents(),
    });

    const collector = message.createMessageComponentCollector({
      time: QUOTE_PANEL_TIMEOUT_MS,
    });

    collector.on("collect", async (i) => {
      if (i.user.id !== interaction.user.id) {
        return i.reply({
          content: "🚫 這是別人的報價面板。",
          flags: MessageFlags.Ephemeral,
        });
      }

      try {
        if (i.customId === "stkq_pick" || i.customId === "stkq_refresh") {
          if (i.customId === "stkq_pick" && i.isStringSelectMenu()) selected = i.values[0];
          await i.deferUpdate();
          await refresh();
          await i.editReply({
            content: "",
            embeds: [buildPanelEmbed(stocks, selected, { volumeBySymbol })],
            components: buildComponents(),
          });
          collector.resetTimer();
          return;
        }

        if (i.customId.startsWith("stkq_chart_")) {
          if (!selected) return i.deferUpdate();
          await i.deferUpdate();
          const period = i.customId.replace("stkq_chart_", "");
          const { container, attachment } = await buildChartContainer(client, {
            guildId,
            symbol: selected,
            period,
          });
          if (!container) {
            await i.followUp({
              content: attachment,
              flags: MessageFlags.Ephemeral,
            });
            return;
          }
          await i.followUp({
            components: [container],
            files: attachment ? [attachment] : [],
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
          });
          collector.resetTimer();
          return;
        }

        if (i.customId === "stkq_buy" || i.customId === "stkq_sell") {
          if (!selected) return i.deferUpdate();
          const isBuy = i.customId === "stkq_buy";
          const modal = new ModalBuilder()
            .setCustomId(`stkq_modal_${isBuy ? "buy" : "sell"}_${selected}`)
            .setTitle(`${isBuy ? "買入" : "賣出"} ${selected}`)
            .addComponents(
              new ActionRowBuilder<TextInputBuilder>().addComponents(
                new TextInputBuilder()
                  .setCustomId("shares")
                  .setLabel(isBuy ? "買入股數" : "賣出股數(可填 all)")
                  .setStyle(TextInputStyle.Short)
                  .setRequired(true)
                  .setMinLength(1)
                  .setMaxLength(6)
                  .setPlaceholder(isBuy ? "例如 10" : "例如 10 或 all")
              )
            );
          await i.showModal(modal);

          const submitted = await i
            .awaitModalSubmit({
              time: 60 * 1000,
              filter: (m) =>
                m.user.id === interaction.user.id &&
                m.customId === `stkq_modal_${isBuy ? "buy" : "sell"}_${selected}`,
            })
            .catch(() => null);

          if (!submitted) return;

          const rawShares = submitted.fields.getTextInputValue("shares").trim();

          if (!isMarketOpen()) {
            return submitted.reply({
              content: "🌙 目前非開盤時間(09:00–21:00 Asia/Taipei)。",
              flags: MessageFlags.Ephemeral,
            });
          }
          const tenure = checkServerTenure(interaction.member);
          if (!tenure.ok)
            return submitted.reply({
              content: tenure.message,
              flags: MessageFlags.Ephemeral,
            });

          if (isBuy) {
            const shares = parseInt(rawShares, 10);
            if (!Number.isInteger(shares) || shares <= 0) {
              return submitted.reply({
                content: "❌ 股數需為正整數。",
                flags: MessageFlags.Ephemeral,
              });
            }
            await submitted.deferReply({ flags: MessageFlags.Ephemeral });
            const result = await buyMarket(client, {
              userId: interaction.user.id,
              guildId,
              username:
                displayNameOf(interaction.member, interaction.user.username),
              member: interaction.member,
              symbol: selected,
              shares,
            });
            if (!result.ok) return submitted.editReply(result.message);
            await submitted.editReply({
              components: [buildBuyResultContainer(result)],
              flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
            });
          } else {
            let shares: number | "all";
            const low = rawShares.toLowerCase();
            if (low === "all") {
              shares = "all";
            } else {
              shares = parseInt(rawShares, 10);
              if (!Number.isInteger(shares) || shares <= 0) {
                return submitted.reply({
                  content: "❌ 股數需為正整數或 `all`。",
                  flags: MessageFlags.Ephemeral,
                });
              }
            }
            await submitted.deferReply();
            const result = await sellMarket(client, {
              userId: interaction.user.id,
              guildId,
              username:
                displayNameOf(interaction.member, interaction.user.username),
              member: interaction.member,
              symbol: selected,
              shares,
            });
            if (!result.ok) return submitted.editReply(result.message);
            await submitted.editReply({
              components: [buildSellResultContainer(result)],
              flags: MessageFlags.IsComponentsV2,
            });
          }

          // 剛成交，把該股的量快取打掉再重撈，讓今日量立刻反映
          invalidateVolume({ guildId, symbol: selected });

          await refresh();
          try {
            await interaction.editReply({
              content: "",
              embeds: [buildPanelEmbed(stocks, selected, { volumeBySymbol })],
              components: buildComponents(),
            });
          } catch {
            /* 訊息已過期可忽略 */
          }
          collector.resetTimer();
        }
      } catch (err) {
        console.log(`[STOCK] /股市 報價 互動失敗:${errStack(err) || err}`.red);
      }
    });

    collector.on("end", async () => {
      try {
        await interaction.editReply({
          content: "",
          embeds: [
            buildPanelEmbed(stocks, selected, { expired: true, volumeBySymbol }),
          ],
          components: buildComponents(true),
        });
      } catch {
        /* 忽略 */
      }
    });
  } catch (err) {
    console.log(`[STOCK] /股市 報價 失敗:${errStack(err) || err}`.red);
    await interaction.editReply("❌ 開啟報價面板失敗。").catch(() => {});
  }
}

type ListedStock = Awaited<ReturnType<typeof fetchListedStocks>>[number];

function buildPanelEmbed(
  stocks: ListedStock[],
  selected: string | null,
  { expired = false, volumeBySymbol }: { expired?: boolean; volumeBySymbol?: Map<string, DailyVolume> } = {},
) {
  const open = isMarketOpen();
  const marketLabel = open ? "🟢 開盤中" : "🌙 收盤";
  const volMap = volumeBySymbol || new Map();

  // 等寬欄位:代號|名稱|報價|今日量
  const maxName = Math.max(...stocks.map((s) => [...s.name].length), 4);
  const padName = (name: string) => {
    const w = [...name].length;
    return name + "　".repeat(Math.max(0, maxName - w));
  };
  const rows = stocks.map((s) => {
    const tag = selected === s.symbol ? "▶︎" : "・";
    const price = (s.currentPrice || 0).toFixed(1).padStart(7, " ");
    const vol = volMap.get(s.symbol);
    const volLabel = vol && vol.totalShares > 0
      ? `量 \`${String(vol.totalShares).padStart(5, " ")}\``
      : "量 \`    -\`";
    const warn = s.listingStatus === "warning" ? "　⚠️下市整理" : "";
    return `${tag} \`${s.symbol}\`　${padName(s.name)}　\`${price}\`　${volLabel}${warn}`;
  });

  const embed = new EmbedBuilder()
    .setTitle("📊 股市報價")
    .setColor(open ? 0x2ecc71 : 0x95a5a6)
    .setDescription(`**${marketLabel}**\n\n${rows.join("\n")}`)
    .setFooter({
      text: `手續費 1%(最低 ${stockSystem.minFee} 逼幣)・ 持股上限 ${stockSystem.maxSharesPerUser} 股 ・ 量=今日成交股數${expired ? " ・ 已逾時" : " ・ 報價時間"}`,
    })
    .setTimestamp();

  if (selected) {
    const cur = stocks.find((s) => s.symbol === selected);
    if (cur) {
      const vol = volMap.get(cur.symbol);
      const volLine = vol && vol.totalShares > 0
        ? `\n今日量 **${vol.totalShares.toLocaleString()}** 股 ・ 買 ${vol.buyShares.toLocaleString()} / 賣 ${vol.sellShares.toLocaleString()}`
        : `\n今日量 — （尚無成交）`;
      embed.addFields({
        name: "目前選擇",
        value: `\`${cur.symbol}\` **${cur.name}** ・ 當前報價 **${(cur.currentPrice || 0).toFixed(1)}**${volLine}`,
      });
    }
  } else {
    embed.addFields({
      name: "操作說明",
      value: "從下拉選擇一支股票後,下方按鈕會解鎖",
    });
  }

  if (stocks.length > QUOTE_SELECT_LIMIT) {
    embed.addFields({
      name: "提示",
      value: `目前上市 ${stocks.length} 檔,下拉選單只放得下前 ${QUOTE_SELECT_LIMIT} 檔;其餘請用 \`/股市 買\`、\`/股市 賣\` 直接輸入代號。`,
    });
  }

  return embed;
}

// 報價面板只呈現「現在還在交易」的股票:下市股（enabled:false）留在同一個
// collection 裡當歷史資料,不過濾掉的話面板會列出買不到的殭屍股,補位上市的
// 新股還可能被 25 檔上限擠掉。
async function fetchListedStocks(client: Client, guildId: string) {
  return client.stockMarketCollection
    .find({ guildId, enabled: { $ne: false } })
    .sort({ symbol: 1 })
    .toArray();
}

async function fetchDailyVolumeMap(
  client: Client,
  guildId: string,
  stocks: ListedStock[],
) {
  const map = new Map<string, DailyVolume>();
  await Promise.all(
    stocks.map(async (s) => {
      try {
        const vol = await getDailyVolume(client, { guildId, symbol: s.symbol });
        map.set(s.symbol, vol);
      } catch (err) {
        console.log(`[STOCK] daily volume fetch failed (${s.symbol}): ${errMessage(err)}`);
      }
    }),
  );
  return map;
}
