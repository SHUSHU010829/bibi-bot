// /賭場 左輪 — 開一桌俄羅斯輪盤，大家押相同賭注進池，開轉後隨機一人中彈輸光，其餘平分。

import crypto = require("crypto");
import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { coinSystem, casino } from "../../config";
import { MONEY_EMOJI } from "../../constants/coin";
import grantCoins = require("../../features/economy/grantCoins");
import { parseCasinoBet } from "../../features/casino/betLimit";
import { buildWaitingPayload } from "../../features/casino/russianRoulette/render";
import { startGame, cancelAndRefund } from "../../features/casino/russianRoulette/service";
import { MODES } from "../../features/casino/russianRoulette/engine";
import type { SendableChannels } from "discord.js";
import type { RussianRouletteGameDoc } from "../../types/db/casino";
import type { RouletteModeKey } from "../../features/casino/russianRoulette/engine";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

function getCfg() {
  return casino?.russianRoulette || {};
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("左輪")
    .setDescription("🔫 開一桌俄羅斯輪盤！押注進池，中彈者輸光，倖存者平分")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((opt) =>
      opt
        .setName("賭注")
        .setDescription("每人押注金額（梭哈打 all，也支援 1.5k、50%）")
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("模式")
        .setDescription("子彈數量：越多人中彈越刺激")
        .setRequired(false)
        .addChoices(
          ...Object.entries(MODES).map(([value, m]) => ({
            name: `${m.emoji} ${m.label}`,
            value,
          }))
        )
    )
    .toJSON(),

  subcommandOnly: true,

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (!coinSystem?.enabled) {
        return interaction.editReply("🔧 金幣系統尚未啟動！");
      }
      if (!client.userCoinsCollection || !client.coinTransactionsCollection) {
        return interaction.editReply("🔧 金幣系統尚未啟動，請聯絡舒舒！");
      }
      if (!client.russianRouletteGamesCollection) {
        return interaction.editReply("🔧 左輪系統未啟動，請聯絡舒舒！");
      }

      const cfg = getCfg();
      if (cfg.enabled === false) {
        return interaction.editReply("🔧 俄羅斯輪盤暫時關閉中！");
      }

      const minAnte = cfg.minAnte ?? 50;
      const maxPlayers = cfg.maxPlayers ?? 6;
      const windowSec = cfg.joinWindowSeconds ?? 120;

      const announceChannelId = guildChannelId(interaction.guildId, "russianRoulette") ?? interaction.channelId;
      const fetchedChannel = await client.channels
        .fetch(announceChannelId)
        .catch(() => null);
      if (!fetchedChannel?.isTextBased?.()) {
        return interaction.editReply("🔧 機器人看不到左輪頻道，請管理員到網站的伺服器設定頁重新選擇。");
      }

      const rawAnte = interaction.options.getString("賭注");
      const mode = (interaction.options.getString("模式") ||
        "standard") as RouletteModeKey;

      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const channelId = announceChannelId;
      const username = displayNameOf(interaction.member, interaction.user.username);

      // 公佈頻道一次只能有一桌等候中
      const existing = await client.russianRouletteGamesCollection.findOne({
        channelId,
        status: "waiting",
      });
      if (existing) {
        return interaction.editReply("🔫 已經有一桌在等人了，先到公佈頻道把那桌打完！");
      }

      const before = await client.userCoinsCollection.findOne({ userId, guildId });
      const balance = before?.totalCoins || 0;
      const parsed = parseCasinoBet(rawAnte, balance);
      if (!parsed.ok) {
        return interaction.editReply(`無法開桌：${parsed.reason}`);
      }
      const ante = parsed.amount;
      if (ante < minAnte) {
        return interaction.editReply(`賭注至少 ${minAnte.toLocaleString()} ${MONEY_EMOJI}。`);
      }
      if (balance < ante) {
        return interaction.editReply(
          `${MONEY_EMOJI} 餘額不足！目前 **${balance.toLocaleString()}**，開桌要押 **${ante.toLocaleString()}**。`
        );
      }

      const gameId = crypto.randomUUID();
      const betResult = await grantCoins(client, {
        userId,
        guildId,
        username,
        avatarHash: interaction.user.avatar,
        amount: -ante,
        source: "bet",
        member: interaction.member,
        meta: { game: "russianRoulette", gameId, kind: "ante" },
      });
      if (!betResult) {
        return interaction.editReply("🔧 扣款失敗，請稍後再試。");
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + windowSec * 1000);
      const announceChannel = fetchedChannel as SendableChannels;

      const state: RussianRouletteGameDoc = {
        gameId,
        guildId,
        channelId,
        messageId: null,
        hostUserId: userId,
        ante,
        mode,
        maxPlayers,
        players: [{ userId, username, ante }],
        status: "waiting",
        createdAt: now,
        updatedAt: now,
        expiresAt,
      };
      await client.russianRouletteGamesCollection.insertOne(state);

      const message = await announceChannel.send(buildWaitingPayload(state));
      await client.russianRouletteGamesCollection.updateOne(
        { gameId },
        { $set: { messageId: message.id, updatedAt: new Date() } }
      );

      const link = `https://discord.com/channels/${guildId}/${announceChannelId}/${message.id}`;
      await interaction.editReply(
        `🔫 已在公佈頻道開桌！前往 ${link} 點「加入」一起玩，${Math.round(windowSec / 60) || 1} 分鐘後自動開轉。`
      );

      const delayMs = expiresAt.getTime() - Date.now();
      if (delayMs > 0) {
        setTimeout(() => {
          startGame(client, gameId).catch((e) =>
            logger.warn(`[ROULETTE] auto-start failed: ${e}`)
          );
        }, delayMs).unref?.();
      }
    } catch (error) {
      logger.error(`/左輪:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 開桌失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
