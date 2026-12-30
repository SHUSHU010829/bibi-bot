import crypto = require("crypto");
import {
  SlashCommandBuilder,
  InteractionContextType,
} from "discord.js";
import { MONEY_EMOJI } from "../../constants/coin";

import { coinSystem, casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { parseCasinoBet } from "../../features/casino/betLimit";
import { startGame } from "../../features/casino/mines/engine";
import { renderMessage } from "../../features/casino/mines/renderer";
import { saveLastBet } from "../../features/casino/replay";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

function getMinesConfig() {
  return casino?.mines || {};
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("踩地雷")
    .setDescription("逐格翻開避開地雷，倍率越翻越高，隨時可收手 💣")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((opt) =>
      opt
        .setName("下注")
        .setDescription("下注金額（梭哈打 all，也支援 1.5k、50%）")
        .setRequired(true)
    )
    .toJSON(),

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
        !client.minesGamesCollection
      ) {
        return interaction.editReply("🔧 金幣系統尚未啟動，請聯絡舒舒！");
      }

      const cfg = getMinesConfig();
      if (cfg.enabled === false) {
        return interaction.editReply("🔧 踩地雷暫時關閉中！");
      }

      const minBet = cfg.minBet ?? 10;
      const cols = cfg.cols ?? 5;
      const rows = cfg.rows ?? 4;
      const n = cols * rows;
      const ttlSec = cfg.gameTtlSeconds ?? 300;
      const houseEdge = cfg.houseEdge ?? 0.02;
      const defaultMines = cfg.defaultMines ?? 3;

      const rawBet = interaction.options.getString("下注");
      // 雷數固定為設定值（中等風險），不開放玩家自選。
      const mines = Math.max(1, Math.min(n - 1, defaultMines));

      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const username = displayNameOf(interaction.member, interaction.user.username);
      const member = interaction.member;

      const existing = await client.minesGamesCollection.findOne({
        userId,
        guildId,
        status: "playing",
      });
      if (existing) {
        return interaction.editReply(
          "💣 你還有一盤地雷沒收尾！先把上一局打完再開新局。"
        );
      }

      const before = await client.userCoinsCollection.findOne({
        userId,
        guildId,
      });
      const balance = before?.totalCoins || 0;
      const parsed = parseCasinoBet(rawBet, balance);
      if (!parsed.ok) {
        return interaction.editReply(`無法下注：${parsed.reason}`);
      }
      const bet = parsed.amount;
      if (bet < minBet) {
        return interaction.editReply(
          `下注金額至少需 **${minBet.toLocaleString()}** credits。`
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
        meta: { game: "mines", gameId, mines },
      });
      if (!betResult) {
        return interaction.editReply("🔧 下注失敗，請稍後再試。");
      }
      const balanceAfter = betResult.doc?.totalCoins ?? balance - bet;

      const initial = startGame({ bet, mines, cols, rows, houseEdge });
      const now = new Date();
      const doc = {
        gameId,
        userId,
        guildId,
        username,
        bet: initial.bet,
        status: initial.status,
        cols: initial.cols,
        rows: initial.rows,
        n: initial.n,
        mines: initial.mines,
        mineSet: initial.mineSet,
        revealed: initial.revealed,
        hitTile: initial.hitTile,
        multiplier: initial.multiplier,
        houseEdge: initial.houseEdge,
        result: initial.result,
        payout: initial.payout,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + ttlSec * 1000),
      };

      await client.minesGamesCollection.insertOne(doc);

      await saveLastBet(client, {
        userId,
        guildId,
        game: "mines",
        payload: { options: { 下注: bet } },
      });

      const payload = await renderMessage(doc, {
        username,
        balance: balanceAfter,
        userId,
        avatarURL: interaction.user.displayAvatarURL(),
      });
      await interaction.editReply(payload);
    } catch (error) {
      logger.error(`/踩地雷:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 踩地雷執行失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
