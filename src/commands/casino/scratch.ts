import crypto = require("crypto");
import {
  SlashCommandBuilder,
  InteractionContextType,
} from "discord.js";
import { MONEY_EMOJI } from "../../constants/coin";

import { coinSystem, casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { parseCasinoBet } from "../../features/casino/betLimit";
import { startGame } from "../../features/casino/scratch/engine";
import { renderMessage } from "../../features/casino/scratch/renderer";
import { saveLastBet } from "../../features/casino/replay";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

function getScratchConfig() {
  return casino?.scratch || {};
}

/** 一種刮刮樂款式。config 的 themes 可以只覆寫部分欄位，缺的讀取端回落到頂層 config。 */
interface ScratchTheme {
  key: string;
  name: string | null;
  emoji: string | null;
  minBet?: number;
  luckyCount?: number;
  numberMax?: number;
  prizes?: { matches: number[]; weight: number }[];
  decoyPrizes?: number[];
}

// 把 config 的 themes 正規化成「款式」清單；沒設定 themes 時退回舊的頂層 config（款式 classic）。
function getThemes(cfg = getScratchConfig()): ScratchTheme[] {
  if (Array.isArray(cfg.themes) && cfg.themes.length > 0) return cfg.themes;
  return [
    {
      key: "classic",
      name: null,
      emoji: null,
      minBet: cfg.minBet,
      luckyCount: cfg.luckyCount,
      numberMax: cfg.numberMax,
      prizes: cfg.prizes,
      decoyPrizes: cfg.decoyPrizes,
    },
  ];
}

// 依款式 key 解析；找不到就回第一個（預設款）。
function resolveTheme(
  cfg: ReturnType<typeof getScratchConfig>,
  key: string | null,
): ScratchTheme {
  const themes = getThemes(cfg);
  return themes.find((t) => t.key === key) || themes[0];
}

function buildScratchBuilder() {
  const cfg = getScratchConfig();
  const themes = getThemes(cfg);
  const builder = new SlashCommandBuilder()
    .setName("刮刮樂")
    .setDescription("買一張刮刮卡，湊滿三個相同符號就中獎 🎫")
    .setContexts(InteractionContextType.Guild);

  builder.addStringOption((opt) =>
    opt
      .setName("下注")
      .setDescription("買卡金額（梭哈打 all，也支援 1.5k、50%）")
      .setRequired(true)
  );

  // 有多種款式才開放「款式」選項
  if (themes.length > 1) {
    builder.addStringOption((opt) => {
      opt
        .setName("款式")
        .setDescription("選擇刮刮卡款式（不同入手價與大獎）")
        .setRequired(false);
      themes.forEach((t) =>
        opt.addChoices({
          name: `${t.emoji ? `${t.emoji} ` : ""}${t.name || "經典"}（最低 ${(t.minBet ?? cfg.minBet ?? 10).toLocaleString()}）`,
          value: t.key,
        })
      );
      return opt;
    });
  }

  return builder;
}

const command: BibiCommand = {
  data: buildScratchBuilder().toJSON(),

  subcommandOnly: true,

  run: async (client, interaction) => {
    await interaction.deferReply();

    try {
      if (!coinSystem?.enabled) {
        return interaction.editReply("🔧 金幣系統尚未啟動！");
      }
      if (
        !client.userCoinsCollection ||
        !client.coinTransactionsCollection ||
        !client.scratchGamesCollection
      ) {
        return interaction.editReply("🔧 金幣系統尚未啟動，請聯絡舒舒！");
      }

      const cfg = getScratchConfig();
      if (cfg.enabled === false) {
        return interaction.editReply("🔧 刮刮樂暫時關閉中！");
      }

      const theme = resolveTheme(cfg, interaction.options.getString("款式"));
      const minBet = theme.minBet ?? cfg.minBet ?? 10;
      const ttlSec = cfg.gameTtlSeconds ?? 300;
      const prizes = theme.prizes ?? cfg.prizes;
      const decoys = theme.decoyPrizes ?? cfg.decoyPrizes;
      const luckyCount = theme.luckyCount ?? cfg.luckyCount ?? 3;
      const numberMax = theme.numberMax ?? cfg.numberMax ?? 99;

      if (!Array.isArray(prizes) || prizes.length === 0) {
        return interaction.editReply("🔧 刮刮樂獎項尚未設定，請聯絡舒舒！");
      }

      const rawBet = interaction.options.getString("下注");

      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const username = displayNameOf(interaction.member, interaction.user.username);
      const member = interaction.member;

      const existing = await client.scratchGamesCollection.findOne({
        userId,
        guildId,
        status: "playing",
      });
      if (existing) {
        return interaction.editReply(
          "🎫 你手上還有一張沒刮完！先把上一張刮完再買新的。"
        );
      }

      const before = await client.userCoinsCollection.findOne({
        userId,
        guildId,
      });
      const balance = before?.totalCoins || 0;
      const parsed = parseCasinoBet(rawBet, balance);
      if (!parsed.ok) {
        return interaction.editReply(`無法買卡：${parsed.reason}`);
      }
      const bet = parsed.amount;
      if (bet < minBet) {
        return interaction.editReply(
          `買卡金額至少需 **${minBet.toLocaleString()}** credits。`
        );
      }
      if (balance < bet) {
        return interaction.editReply(
          `${MONEY_EMOJI} 餘額不足！目前 **${balance.toLocaleString()}** credits，無法下注 ${bet.toLocaleString()}。`
        );
      }

      const gameId = crypto.randomUUID();

      const betResult = await grantCoins(client, {
        userId,
        guildId,
        username,
        avatarHash: interaction.user.avatar,
        amount: -bet,
        source: "bet",
        member,
        meta: { game: "scratch", gameId },
      });
      if (!betResult) {
        return interaction.editReply("🔧 買卡失敗，請稍後再試。");
      }
      const balanceAfter = betResult.doc?.totalCoins ?? balance - bet;

      const initial = startGame({
        bet,
        prizes,
        luckyCount,
        numberMax,
        decoys,
      });
      const now = new Date();
      const doc = {
        gameId,
        userId,
        guildId,
        username,
        themeKey: theme.key,
        themeName: theme.name || null,
        themeEmoji: theme.emoji || null,
        bet: initial.bet,
        status: initial.status,
        luckyNumbers: initial.luckyNumbers,
        cells: initial.cells,
        winIndices: initial.winIndices,
        matchCount: initial.matchCount,
        revealed: initial.revealed,
        multiplier: initial.multiplier,
        result: initial.result,
        payout: initial.payout,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + ttlSec * 1000),
      };

      await client.scratchGamesCollection.insertOne(doc);

      await saveLastBet(client, {
        userId,
        guildId,
        game: "scratch",
        payload: { options: { 下注: bet, 款式: theme.key } },
      });

      const payload = await renderMessage(doc, {
        username,
        balance: balanceAfter,
        userId,
        avatarURL: interaction.user.displayAvatarURL(),
      });
      await interaction.editReply(payload);
    } catch (error) {
      logger.error(`/刮刮樂:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 刮刮樂執行失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
