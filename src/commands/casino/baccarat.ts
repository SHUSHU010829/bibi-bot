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
import { deal, settleRound, cardLabel } from "../../features/casino/baccarat/engine";
import generateBaccaratCard = require("../../utils/generateBaccaratCard");
import { saveLastBet, buildReplayRow } from "../../features/casino/replay";
import { buildCasinoEmbed } from "../../features/casino/casinoEmbed";
import type { SlashCommandStringOption } from "discord.js";
import type { BaccaratBet } from "../../features/casino/baccarat/engine";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const BET_CHOICES = [
  { name: "莊 (1:0.95)", value: "banker" },
  { name: "閒 (1:1)", value: "player" },
  { name: "和 (1:8)", value: "tie" },
  { name: "莊對 (1:11)", value: "banker_pair" },
  { name: "閒對 (1:11)", value: "player_pair" },
];

const BET_LABELS: Record<string, string> = {
  banker: "莊",
  player: "閒",
  tie: "和",
  banker_pair: "莊對",
  player_pair: "閒對",
};

const MAX_BETS = 3;

function describeBet(type: string) {
  return BET_LABELS[type] || "未知";
}

function buildBetOptionGroup(builder: SlashCommandBuilder, idx: number) {
  const suffix = idx === 1 ? "" : String(idx);
  builder
    .addStringOption((opt: SlashCommandStringOption) =>
      opt
        .setName(`押法${suffix}`)
        .setDescription(idx === 1 ? "選擇下注類型（第 1 注）" : `第 ${idx} 注的押法（選填）`)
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
  .setName("百家樂")
  .setDescription("莊閒對決，押中拿賠彩 🎴（最多同時押 3 注）")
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

      const cfg = casino?.baccarat || {};
      const minBet = cfg.minBet ?? 10;
      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const username = displayNameOf(interaction.member, interaction.user.username);
      const member = interaction.member;

      const before = await client.userCoinsCollection.findOne({ userId, guildId });
      const balance = before?.totalCoins || 0;

      const bets: BaccaratBet[] = [];
      for (let i = 1; i <= MAX_BETS; i += 1) {
        const suffix = i === 1 ? "" : String(i);
        const type = interaction.options.getString(
          `押法${suffix}`,
        ) as BaccaratBet["type"] | null;
        const amountRaw = interaction.options.getString(`金額${suffix}`);
        if (!type) continue;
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
        bets.push({ type, amount });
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
          game: "baccarat",
          bets: bets.map((b) => ({ type: b.type, amount: b.amount })),
          roundId,
        },
      });
      if (!betResult) {
        return interaction.editReply("🔧 下注失敗，請稍後再試。");
      }

      const dealResult = deal();
      const round = settleRound(bets, dealResult);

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
            game: "baccarat",
            outcome: dealResult.outcome,
            results: round.results.map((r) => ({
              type: r.bet.type,
              amount: r.bet.amount,
              won: r.won,
              push: r.push,
              payout: r.payout,
              multiplier: r.multiplier,
            })),
            roundId,
          },
        });
        balanceAfter = payoutResult?.doc?.totalCoins ?? balanceAfter + round.totalPayout;
      }

      const playerCards = dealResult.player.map(cardLabel).join(" ");
      const bankerCards = dealResult.banker.map(cardLabel).join(" ");
      const handLines = [
        `閒 ${playerCards} ＝ ${dealResult.playerTotal}${dealResult.playerPair ? "（對子）" : ""}`,
        `莊 ${bankerCards} ＝ ${dealResult.bankerTotal}${dealResult.bankerPair ? "（對子）" : ""}`,
      ];

      const betLines = round.results.map((r, i) => {
        const label = describeBet(r.bet.type);
        if (r.won) {
          return `・第 ${i + 1} 注 **${label}**（押 ${r.bet.amount.toLocaleString()}）✨ 中 +${r.payout.toLocaleString()}`;
        }
        if (r.push) {
          return `・第 ${i + 1} 注 **${label}**（押 ${r.bet.amount.toLocaleString()}）🤝 和局退回 ${r.payout.toLocaleString()}`;
        }
        return `・第 ${i + 1} 注 **${label}**（押 ${r.bet.amount.toLocaleString()}）💸 沒中`;
      });

      const outcomeText =
        dealResult.outcome === "banker"
          ? "莊家贏"
          : dealResult.outcome === "player"
          ? "閒家贏"
          : "和局";

      const net = round.totalPayout - totalBet;
      const headline =
        round.totalPayout > 0
          ? `🎴 ${outcomeText}！總派彩 **+${round.totalPayout.toLocaleString()}** credits`
          : `💸 ${outcomeText}，全部沒中，下次加油！`;

      const lines = [...handLines, "", ...betLines];
      if (balanceAfter <= 0) {
        lines.push("🚨 **你破產了！** 餘額歸零，去發言、聊天賺金幣再來吧！");
      }

      const replayOptions: Record<string, string | number> = {};
      bets.forEach((b, i) => {
        const suffix = i === 0 ? "" : String(i + 1);
        replayOptions[`押法${suffix}`] = b.type;
        replayOptions[`金額${suffix}`] = b.amount;
      });
      await saveLastBet(client, {
        userId,
        guildId,
        game: "baccarat",
        payload: { options: replayOptions },
      });

      const outcome = net > 0 ? "win" : net < 0 ? "lose" : "neutral";

      let attachment: AttachmentBuilder | null = null;
      try {
        const buf = await generateBaccaratCard({
          player: dealResult.player,
          banker: dealResult.banker,
          playerTotal: dealResult.playerTotal,
          bankerTotal: dealResult.bankerTotal,
          outcome: dealResult.outcome,
          playerPair: dealResult.playerPair,
          bankerPair: dealResult.bankerPair,
          betLabel: bets.length === 1
            ? describeBet(bets[0].type)
            : `${bets.length} 注合押`,
          betAmount: totalBet,
          payout: round.totalPayout,
          net,
          balance: balanceAfter,
          username,
        });
        attachment = new AttachmentBuilder(buf, {
          name: `baccarat-${roundId}.png`,
        });
      } catch (cardErr) {
        logger.warn(
          `baccarat card render failed, falling back to text: ${errMessage(cardErr)}`);
      }

      const embed = buildCasinoEmbed({
        game: "🎴 百家樂",
        user: {
          id: interaction.user.id,
          displayName: username,
          avatarURL: interaction.user.displayAvatarURL(),
        },
        outcome,
        headline,
        lines,
        bet: totalBet,
        net,
        balance: balanceAfter,
        imageName: attachment?.name,
      });

      await interaction.editReply({
        content: "",
        embeds: [embed],
        files: attachment ? [attachment] : [],
        components: [buildReplayRow("baccarat", userId, { name: username })],
      });
    } catch (error) {
      logger.error(`/百家樂:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 百家樂執行失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
