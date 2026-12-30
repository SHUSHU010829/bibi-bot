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
import { rollThree } from "../../features/casino/sicbo/dice";
import { settleRound } from "../../features/casino/sicbo/engine";
import {
  isValidBet,
  describeBet,
  NEEDS_VALUE,
} from "../../features/casino/sicbo/paytable";
import generateSicboCard = require("../../utils/generateSicboCard");
import { saveLastBet, buildReplayRow } from "../../features/casino/replay";
import { buildCasinoEmbed } from "../../features/casino/casinoEmbed";
import type {
  SlashCommandStringOption,
  SlashCommandIntegerOption,
} from "discord.js";
import type { SicboBet } from "../../features/casino/sicbo/engine";
import type { SicboBetType } from "../../features/casino/sicbo/paytable";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const BET_CHOICES = [
  { name: "大 (11-17)", value: "big" },
  { name: "小 (4-10)", value: "small" },
  { name: "任意圍骰 (三同)", value: "triple_any" },
  { name: "對子 (兩同)", value: "double" },
  { name: "圍骰 (指定三同)", value: "triple_specific" },
  { name: "單骰 (押點數)", value: "single" },
  { name: "總點數", value: "total" },
];

const MAX_BETS = 3;

function buildBetOptionGroup(builder: SlashCommandBuilder, idx: number) {
  const required = false;
  const suffix = idx === 1 ? "" : String(idx);
  builder
    .addStringOption((opt: SlashCommandStringOption) =>
      opt
        .setName(`押法${suffix}`)
        .setDescription(idx === 1 ? "選擇下注類型（第 1 注）" : `第 ${idx} 注的押法（選填）`)
        .setRequired(required)
        .addChoices(...BET_CHOICES)
    )
    .addStringOption((opt: SlashCommandStringOption) =>
      opt
        .setName(`金額${suffix}`)
        .setDescription(idx === 1 ? "第 1 注金額（可打 all、1.5k、50%）" : `第 ${idx} 注金額（可打 all）`)
        .setRequired(required)
    )
    .addIntegerOption((opt: SlashCommandIntegerOption) =>
      opt
        .setName(`數值${suffix}`)
        .setDescription("單骰/對子/圍骰需要 1-6；總點數需要 4-17")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(17)
    );
  return builder;
}

const builder = new SlashCommandBuilder()
  .setName("骰寶")
  .setDescription("擲三顆骰子賭運氣 🎲（最多同時押 3 注）")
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

      const minBet = casino?.sicbo?.minBet ?? 10;
      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const username = displayNameOf(interaction.member, interaction.user.username);
      const member = interaction.member;

      const before = await client.userCoinsCollection.findOne({ userId, guildId });
      const balance = before?.totalCoins || 0;

      // 解析 1~3 注
      const bets: SicboBet[] = [];
      for (let i = 1; i <= MAX_BETS; i += 1) {
        const suffix = i === 1 ? "" : String(i);
        // 押法是 addChoices 固定的選項，不會是別的字串
        const type = interaction.options.getString(
          `押法${suffix}`,
        ) as SicboBetType | null;
        const amountRaw = interaction.options.getString(`金額${suffix}`);
        const valueRaw = interaction.options.getInteger(`數值${suffix}`);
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
        const needsValue = NEEDS_VALUE.includes(type);
        if (needsValue && valueRaw === null) {
          return interaction.editReply(
            `第 ${i} 注：「${describeBet(type, null)}」需要指定**數值**參數。`
          );
        }
        const value = needsValue ? valueRaw : null;
        if (!isValidBet(type, value)) {
          if (type === "single" || type === "double" || type === "triple_specific") {
            return interaction.editReply(
              `第 ${i} 注：「${describeBet(type, null)}」的**數值**必須是 1-6。`
            );
          }
          if (type === "total") {
            return interaction.editReply(
              `第 ${i} 注：「總點數」的**數值**必須是 4-17（3、18 與圍骰重複）。`
            );
          }
          return interaction.editReply(`第 ${i} 注：下注參數錯誤。`);
        }
        bets.push({ type, value, amount });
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

      // 一次扣完所有注
      const betResult = await grantCoins(client, {
        userId,
        guildId,
        username,
        avatarHash: interaction.user.avatar,
        amount: -totalBet,
        source: "bet",
        member,
        meta: {
          game: "sicbo",
          bets: bets.map((b) => ({ type: b.type, value: b.value, amount: b.amount })),
          roundId,
        },
      });
      if (!betResult) {
        return interaction.editReply("🔧 下注失敗，請稍後再試。");
      }

      // 擲骰、結算
      const dice = rollThree();
      const sum = dice[0] + dice[1] + dice[2];
      const isTriple = dice[0] === dice[1] && dice[1] === dice[2];
      const round = settleRound(bets, dice);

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
            game: "sicbo",
            results: round.results.map((r) => ({
              type: r.bet.type,
              value: r.bet.value,
              amount: r.bet.amount,
              won: r.won,
              payout: r.payout,
              multiplier: r.multiplier,
            })),
            roundId,
          },
        });
        balanceAfter = payoutResult?.doc?.totalCoins ?? balanceAfter + round.totalPayout;
      }

      // 圖卡：以最高賠率那注作主要顯示，其他注列在文字
      // bets 至少一注（上面已擋 0 注），results 與 bets 一對一，所以不必給初始值
      const primary = round.results.reduce((best, r) =>
        r.payout > best.payout ? r : best,
      );

      let attachment: AttachmentBuilder | null = null;
      try {
        const buf = await generateSicboCard({
          userId,
          username,
          dice,
          sum,
          betLabel: bets.length === 1
            ? describeBet(primary.bet.type, primary.bet.value)
            : `${bets.length} 注合押`,
          betAmount: totalBet,
          won: round.totalPayout > 0,
          isTriple,
          payout: round.totalPayout,
          multiplier: primary?.multiplier ?? 0,
          balance: balanceAfter,
        });
        attachment = new AttachmentBuilder(buf, {
          name: `sicbo-${roundId}.png`,
        });
      } catch (cardErr) {
        logger.warn(
          `sicbo card render failed, falling back to text: ${errMessage(cardErr)}`);
      }

      const lines = round.results.map((r, i) => {
        const label = describeBet(r.bet.type, r.bet.value);
        if (r.won) {
          return `・第 ${i + 1} 注 **${label}**（押 ${r.bet.amount.toLocaleString()}）✨ 中 +${r.payout.toLocaleString()}（×${r.multiplier}）`;
        }
        return `・第 ${i + 1} 注 **${label}**（押 ${r.bet.amount.toLocaleString()}）💸 沒中`;
      });

      const headline = round.totalPayout > 0
        ? isTriple && round.totalPayout >= totalBet * 30
          ? `🎉 **圍骰大獎！** ${dice.join("・")} = ${sum}，總派彩 **+${round.totalPayout.toLocaleString()}** credits`
          : `✨ ${dice.join("・")} = ${sum}，總派彩 **+${round.totalPayout.toLocaleString()}** credits`
        : `💸 ${dice.join("・")} = ${sum}，全部沒中，下次加油！`;

      const net = round.totalPayout - totalBet;

      const bankruptLine =
        balanceAfter <= 0
          ? `🚨 **你破產了！** 餘額歸零，去發言、聊天賺金幣再來吧！`
          : "";

      // 紀錄上一注（押法/金額/數值），供「再來一局」用相同押注重跑
      const replayOptions: Record<string, string | number | null> = {};
      bets.forEach((b, i) => {
        const suffix = i === 0 ? "" : String(i + 1);
        replayOptions[`押法${suffix}`] = b.type;
        replayOptions[`金額${suffix}`] = b.amount;
        replayOptions[`數值${suffix}`] = b.value ?? null;
      });
      await saveLastBet(client, {
        userId,
        guildId,
        game: "sicbo",
        payload: { options: replayOptions },
      });

      // 結果改用賭場共用 embed 呈現：作者放玩家頭像／名稱，圖片塞進 embed 內。
      const outcome = net > 0 ? "win" : net < 0 ? "lose" : "neutral";

      // 保留原本 content 內的每注明細與破產提示。
      const extraLines = [...lines];
      if (bankruptLine) extraLines.push(bankruptLine);

      const embed = buildCasinoEmbed({
        game: "🎲 骰寶",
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
        components: [buildReplayRow("sicbo", userId, { name: username })],
      });
    } catch (error) {
      logger.error(`/骰寶:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 骰寶執行失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
