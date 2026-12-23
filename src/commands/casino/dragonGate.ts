import crypto = require("crypto");
import {
  SlashCommandBuilder,
  InteractionContextType,
} from "discord.js";
import { MONEY_EMOJI } from "../../constants/coin";

import { coinSystem, casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { startGame } from "../../features/casino/dragonGate/engine";
import { renderMessage } from "../../features/casino/dragonGate/renderer";
import { saveLastBet } from "../../features/casino/replay";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

function getDragonGateConfig() {
  return casino?.dragonGate || {};
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("射龍門")
    .setDescription("🐉 入場費 50。看完柱牌再決定要不要補注射第三張！")
    .setContexts(InteractionContextType.Guild)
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
        !client.dragonGateGamesCollection
      ) {
        return interaction.editReply("🔧 金幣系統尚未啟動，請聯絡舒舒！");
      }

      const cfg = getDragonGateConfig();
      if (cfg.enabled === false) {
        return interaction.editReply("🔧 射龍門暫時關閉中！");
      }

      const ante = cfg.ante ?? 50;
      const ttlSec = cfg.gameTtlSeconds ?? 300;
      const houseEdge = cfg.houseEdge ?? 0.05;

      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const username = displayNameOf(interaction.member, interaction.user.username);
      const member = interaction.member;

      // 同時只能有一局未結算
      const existing = await client.dragonGateGamesCollection.findOne({
        userId,
        guildId,
        status: "awaitingChoice",
      });
      if (existing) {
        return interaction.editReply(
          "🐉 你還有一局射龍門沒收尾！先把上一局打完再開新局。"
        );
      }

      const before = await client.userCoinsCollection.findOne({
        userId,
        guildId,
      });
      const balance = before?.totalCoins || 0;
      if (balance < ante) {
        return interaction.editReply(
          `${MONEY_EMOJI} 餘額不足！射龍門入場費 **${ante.toLocaleString()}** credits，目前 **${balance.toLocaleString()}**。`
        );
      }

      const gameId = crypto.randomUUID();

      const anteResult = await grantCoins(client, {
        userId,
        guildId,
        username,
        avatarHash: interaction.user.avatar,
        amount: -ante,
        source: "bet",
        member,
        meta: { game: "dragonGate", gameId, ante, stage: "ante" },
      });
      if (!anteResult) {
        return interaction.editReply("🔧 入場費扣款失敗，請稍後再試。");
      }
      const balanceAfter = anteResult.doc?.totalCoins ?? balance - ante;

      const initial = startGame({ ante, houseEdge });
      const now = new Date();
      const doc = {
        gameId,
        userId,
        guildId,
        username,
        ante: initial.ante,
        bet: initial.bet,
        lock: initial.lock,
        status: initial.status,
        deck: initial.deck,
        gateLow: initial.gateLow,
        gateHigh: initial.gateHigh,
        pushHistory: initial.pushHistory,
        thirdCard: initial.thirdCard,
        houseEdge: initial.houseEdge,
        multiplier: initial.multiplier,
        result: initial.result,
        payout: initial.payout,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + ttlSec * 1000),
      };

      await client.dragonGateGamesCollection.insertOne(doc);

      // 射龍門無下注選項（入場費固定），重玩等於再開一局
      await saveLastBet(client, {
        userId,
        guildId,
        game: "dragonGate",
        payload: { options: {} },
      });

      const payload = await renderMessage(
        { ...doc, gameId },
        {
          username,
          balance: balanceAfter,
          userId,
          avatarURL: interaction.user.displayAvatarURL(),
        }
      );
      await interaction.editReply(payload);
    } catch (error) {
      logger.error(`/射龍門:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 射龍門執行失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
