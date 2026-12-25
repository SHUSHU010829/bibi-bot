import crypto = require("crypto");
import {
  SlashCommandBuilder,
  AttachmentBuilder,
  InteractionContextType,
} from "discord.js";
import { MONEY_EMOJI } from "../../constants/coin";
import { coinSystem, casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { parseCasinoBet, overLimitReason } from "../../features/casino/betLimit";
import {
  SYMBOLS,
  SYMBOL_BY_KEY,
  rollThree,
  symbolLabel,
  settleRound,
} from "../../features/casino/fishPrawnCrab/engine";
import generateFishPrawnCrabCard = require("../../utils/generateFishPrawnCrabCard");
import { saveLastBet, buildReplayRow } from "../../features/casino/replay";
import { buildCasinoEmbed } from "../../features/casino/casinoEmbed";
import type { SlashCommandStringOption } from "discord.js";
import type { FpcBet } from "../../features/casino/fishPrawnCrab/engine";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const BET_CHOICES = SYMBOLS.map((s) => ({
  name: `${s.emoji} ${s.name}`,
  value: s.key,
}));

const MAX_BETS = 3;

function buildBetOptionGroup(builder: SlashCommandBuilder, idx: number) {
  const suffix = idx === 1 ? "" : String(idx);
  builder
    .addStringOption((opt: SlashCommandStringOption) =>
      opt
        .setName(`押法${suffix}`)
        .setDescription(idx === 1 ? "選擇要押的符號（第 1 注）" : `第 ${idx} 注押的符號（選填）`)
        .setRequired(false)
        .addChoices(...BET_CHOICES)
    )
    .addStringOption((opt: SlashCommandStringOption) =>
      opt
        .setName(`金額${suffix}`)
        .setDescription(idx === 1 ? "第 1 注金額（可打 all、1.5k、50%）" : `第 ${idx} 注金額（可打 all）`)
        .setRequired(false)
    );
  return builder;
}

const builder = new SlashCommandBuilder()
  .setName("魚蝦蟹")
  .setDescription("擲三顆魚蝦蟹骰賭運氣 🦀（最多同時押 3 注）")
  .setContexts(InteractionContextType.Guild);
for (let i = 1; i <= MAX_BETS; i += 1) buildBetOptionGroup(builder, i);

const command: BibiCommand = {
  data: builder.toJSON(),

  subcommandOnly: true,

  run: async (client, interaction) => {
    await interaction.deferReply();

    try {
      if (!coinSystem?.enabled) {
        return interaction.editReply("🔧 金幣系統尚未啟動！");
      }
      if (!client.userCoinsCollection || !client.coinTransactionsCollection) {
        return interaction.editReply("🔧 金幣系統尚未啟動，請聯絡舒舒！");
      }

      const cfg = casino?.fishPrawnCrab || {};
      const minBet = cfg.minBet ?? 10;
      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const username = displayNameOf(interaction.member, interaction.user.username);
      const member = interaction.member;

      const before = await client.userCoinsCollection.findOne({ userId, guildId });
      const balance = before?.totalCoins || 0;

      const bets: FpcBet[] = [];
      for (let i = 1; i <= MAX_BETS; i += 1) {
        const suffix = i === 1 ? "" : String(i);
        const symbol = interaction.options.getString(`押法${suffix}`);
        const amountRaw = interaction.options.getString(`金額${suffix}`);
        if (!symbol) continue;
        if (amountRaw === null || amountRaw === undefined) {
          return interaction.editReply(`第 ${i} 注少了金額！`);
        }
        const parsed = parseCasinoBet(amountRaw, balance);
        if (!parsed.ok) {
          return interaction.editReply(`第 ${i} 注無法下注：${parsed.reason}`);
        }
        const amount = parsed.amount;
        if (amount < minBet) {
          return interaction.editReply(
            `第 ${i} 注金額至少需 ${minBet.toLocaleString()} credits。`
          );
        }
        if (!SYMBOL_BY_KEY[symbol]) {
          return interaction.editReply(`第 ${i} 注：押法錯誤。`);
        }
        bets.push({ symbol, amount });
      }

      if (bets.length === 0) {
        return interaction.editReply("至少要押一注！");
      }

      const totalBet = bets.reduce((s, b) => s + b.amount, 0);
      const overLimit = overLimitReason(totalBet);
      if (overLimit) return interaction.editReply(`無法下注：${overLimit}（${bets.length} 注合計）。`);

      if (balance < totalBet) {
        return interaction.editReply(
          `${MONEY_EMOJI} 餘額不足！目前 **${balance.toLocaleString()}** credits，無法下注 ${totalBet.toLocaleString()}（${bets.length} 注合計）。`
        );
      }

      const roundId = crypto.randomUUID();

      const betResult = await grantCoins(client, {
        userId,
        guildId,
        username,
        avatarHash: interaction.user.avatar,
        amount: -totalBet,
        source: "bet",
        member,
        meta: {
          game: "fishPrawnCrab",
          bets: bets.map((b) => ({ symbol: b.symbol, amount: b.amount })),
          roundId,
        },
      });
      if (!betResult) {
        return interaction.editReply("🔧 下注失敗，請稍後再試。");
      }

      const roll = rollThree();
      const round = settleRound(bets, roll);

      let balanceAfter = betResult.doc?.totalCoins ?? balance - totalBet;

      if (round.totalPayout > 0) {
        const payoutResult = await grantCoins(client, {
          userId,
          guildId,
          username,
          avatarHash: interaction.user.avatar,
          amount: round.totalPayout,
          source: "payout",
          member,
          meta: {
            game: "fishPrawnCrab",
            results: round.results.map((r) => ({
              symbol: r.bet.symbol,
              amount: r.bet.amount,
              won: r.won,
              payout: r.payout,
              multiplier: r.multiplier,
              count: r.count,
            })),
            roundId,
          },
        });
        balanceAfter = payoutResult?.doc?.totalCoins ?? balanceAfter + round.totalPayout;
      }

      const rolledStr = roll.map((k) => symbolLabel(k)).join("・");

      const net = round.totalPayout - totalBet;

      let attachment: AttachmentBuilder | null = null;
      try {
        const buf = await generateFishPrawnCrabCard({
          userId,
          username,
          roll,
          results: round.results,
          totalPayout: round.totalPayout,
          betAmount: totalBet,
          net,
          balance: balanceAfter,
        });
        attachment = new AttachmentBuilder(buf, {
          name: `fpc-${roundId}.png`,
        });
      } catch (cardErr) {
        logger.warn(
          `fishPrawnCrab card render failed, falling back to text: ${errMessage(cardErr)}`);
      }

      const lines = round.results.map((r, i) => {
        const label = symbolLabel(r.bet.symbol);
        if (r.won) {
          return `・第 ${i + 1} 注 **${label}**（押 ${r.bet.amount.toLocaleString()}）✨ 開出 ${r.count} 顆 +${r.payout.toLocaleString()}（${r.count}:1）`;
        }
        return `・第 ${i + 1} 注 **${label}**（押 ${r.bet.amount.toLocaleString()}）💸 沒中`;
      });

      const headline =
        round.totalPayout > 0
          ? `✨ 開出 ${rolledStr}，總派彩 **+${round.totalPayout.toLocaleString()}** credits`
          : `💸 開出 ${rolledStr}，全部沒中，下次加油！`;

      const bankruptLine =
        balanceAfter <= 0
          ? `🚨 **你破產了！** 餘額歸零，去發言、聊天賺金幣再來吧！`
          : "";

      const replayOptions: Record<string, string | number> = {};
      bets.forEach((b, i) => {
        const suffix = i === 0 ? "" : String(i + 1);
        replayOptions[`押法${suffix}`] = b.symbol;
        replayOptions[`金額${suffix}`] = b.amount;
      });
      await saveLastBet(client, {
        userId,
        guildId,
        game: "fishPrawnCrab",
        payload: { options: replayOptions },
      });

      const outcome = net > 0 ? "win" : net < 0 ? "lose" : "neutral";

      const extraLines = [...lines];
      if (bankruptLine) extraLines.push(bankruptLine);

      const embed = buildCasinoEmbed({
        game: "🦀 魚蝦蟹",
        user: {
          id: interaction.user.id,
          displayName: displayNameOf(interaction.member, interaction.user.username),
          avatarURL: interaction.user.displayAvatarURL(),
        },
        outcome,
        headline,
        lines: extraLines,
        bet: totalBet,
        net,
        balance: balanceAfter,
        imageName: attachment?.name,
      });

      await interaction.editReply({
        content: "",
        embeds: [embed],
        files: attachment ? [attachment] : [],
        components: [buildReplayRow("fishPrawnCrab", userId, { name: username })],
      });
    } catch (error) {
      logger.error(`/魚蝦蟹:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 魚蝦蟹執行失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
