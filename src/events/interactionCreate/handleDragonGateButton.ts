import {
MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder
} from "discord.js";
import { MONEY_EMOJI } from "../../constants/coin";

import { casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { parseCasinoBet, maxBet } from "../../features/casino/betLimit";
import { fold, shoot } from "../../features/casino/dragonGate/engine";
import { renderMessage } from "../../features/casino/dragonGate/renderer";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, ModalSubmitInteraction } from "discord.js";


import type { WithId } from "mongodb";
import type { DragonGateGameDoc } from "../../types/db/casino";
import type { DragonGateState } from "../../features/casino/dragonGate/engine";
// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
function getDragonGateConfig() {
  return casino?.dragonGate || {};
}

async function handleDragonGateButton(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction) {
  try {
    if (!interaction.isButton() && !interaction.isModalSubmit()) return;
    if (!interaction.customId?.startsWith("dg_")) return;
    if (!client.dragonGateGamesCollection) return;

    // customId 格式：dg_<action>_<gameId>，gameId 是 uuid 含 "-"
    const rest = interaction.customId.slice("dg_".length);
    const splitIdx = rest.indexOf("_");
    if (splitIdx < 0) return;
    const action = rest.slice(0, splitIdx);
    const gameId = rest.slice(splitIdx + 1);

    if (!["bet", "fold", "modal"].includes(action)) return;

    // 速率限制
    const rl = consume(interaction.user.id, "btn:dragonGate", {
      windowMs: 1000,
      max: 1,
    });
    if (!rl.allowed) {
      try {
        await interaction.reply({
          content: `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (_) { /* noop */ }
      return;
    }

    if (interaction.isButton() && action === "bet") {
      return openBetModal(client, interaction, gameId);
    }

    if (interaction.isModalSubmit() && action === "modal") {
      return submitBet(client, interaction, gameId);
    }

    if (interaction.isButton() && action === "fold") {
      return handleFold(client, interaction, gameId);
    }
  } catch (error) {
    logger.error(
      { source: "dragonGate-button", userId: interaction.user?.id, customId: interaction.customId, err: errMessage(error), stack: errStack(error) },
      "射龍門按鈕處理失敗"
    );
    trackError("dragonGate-button", error, { userId: interaction.user?.id, customId: interaction.customId });
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({
          content: "🔧 射龍門按鈕處理失敗，請呼叫舒舒！",
          flags: MessageFlags.Ephemeral,
        });
      } else {
        await interaction.reply({
          content: "🔧 射龍門按鈕處理失敗，請呼叫舒舒！",
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (_) {
      /* noop */
    }
  }
};

// 回傳值收窄成引擎的 DragonGateState：DB 的 status / result 多了逾時退款用的 abandoned，
// 下面已確認這局還在 awaitingChoice，那種局的 result 一定還是引擎的那幾種。
async function loadGameForUser(
  client: Client,
  interaction: ButtonInteraction | ModalSubmitInteraction,
  gameId: string,
  replyEphemeral: boolean,
): Promise<(WithId<DragonGateGameDoc> & DragonGateState) | null> {
  const state = await client.dragonGateGamesCollection.findOne({ gameId });
  const reply = async (content: string) => {
    if (replyEphemeral) {
      return interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
    return interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  };
  if (!state) {
    await reply("🐉 這局已過期或找不到了。");
    return null;
  }
  if (state.userId !== interaction.user.id) {
    await reply("🚫 這不是你的局！別亂按 ㄎㄎ");
    return null;
  }
  if (state.status !== "awaitingChoice") {
    await reply("🐉 這局已結束或無法操作。");
    return null;
  }
  return state as WithId<DragonGateGameDoc> & DragonGateState;
}

async function openBetModal(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction, gameId: string) {
  const state = await loadGameForUser(client, interaction, gameId, true);
  if (!state) return;

  const cfg = getDragonGateConfig();
  const minBet = cfg.minBet ?? 50;

  const modal = new ModalBuilder()
    .setCustomId(`dg_modal_${gameId}`)
    .setTitle(`補注射龍門 ×${(state.multiplier || 0).toFixed(2)}`);
  const input = new TextInputBuilder()
    .setCustomId("amount")
    .setLabel(`下注金額（${minBet.toLocaleString()}～${maxBet().toLocaleString()}，梭哈打 all）`)
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setPlaceholder(`例如 100 或 all`)
    .setMinLength(1)
    .setMaxLength(10);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));

  await (interaction as ButtonInteraction).showModal(modal);
}

async function handleFold(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction, gameId: string) {
  if (!(await deferUpdateSafe(interaction))) {
    logger.warn(
      { source: "dragonGate-button", gameId },
      "互動已逾期,無法 defer"
    );
    trackError("dragonGate-button", { code: 10062 }, { gameId, reason: "expired" });
    return;
  }

  const state = await loadGameForUser(client, interaction, gameId, false);
  if (!state) return;

  const next = fold(state);
  const cfg = getDragonGateConfig();
  const ttlSec = cfg.gameTtlSeconds ?? 300;
  const now = new Date();

  await client.dragonGateGamesCollection.updateOne(
    { _id: state._id, status: "awaitingChoice" },
    {
      $set: {
        status: next.status,
        result: next.result,
        payout: next.payout,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + ttlSec * 1000),
      },
    }
  );

  const after = await client.userCoinsCollection.findOne({
    userId: state.userId,
    guildId: state.guildId,
  });
  const balanceAfter = after?.totalCoins || 0;

  const payload = await renderMessage(
    { ...next, gameId, userId: state.userId },
    {
      username: state.username,
      balance: balanceAfter,
      userId: state.userId,
      avatarURL: interaction.user.displayAvatarURL(),
    }
  );
  await interaction.editReply({ ...payload, attachments: [] });
  trackSuccess("dragonGate-button");
}

async function submitBet(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction, gameId: string) {
  const raw = (interaction as ModalSubmitInteraction).fields.getTextInputValue("amount").trim();

  const cfg = getDragonGateConfig();
  const minBet = cfg.minBet ?? 50;

  // 需先讀餘額才能換算 all / 百分比
  const preDoc = await client.userCoinsCollection.findOne({
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  const preBalance = preDoc?.totalCoins || 0;
  const parsed = parseCasinoBet(raw, preBalance);
  if (!parsed.ok) {
    return interaction.reply({
      content: `❌ 無法下注：${parsed.reason}`,
      flags: MessageFlags.Ephemeral,
    });
  }
  // 梭哈（all）：補注鎖倉為 2 倍，取 floor(餘額/2) 讓鎖倉剛好等於餘額
  const bet = parsed.mode === "all" ? Math.min(Math.floor(preBalance / 2), maxBet()) : parsed.amount;
  if (bet < minBet) {
    return interaction.reply({
      content: `❌ 至少下注 ${minBet.toLocaleString()} credits（可打 all 梭哈）`,
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!(await deferUpdateSafe(interaction))) {
    logger.warn(
      { source: "dragonGate-button", gameId },
      "modal 互動已逾期"
    );
    return;
  }

  const state = await loadGameForUser(client, interaction, gameId, false);
  if (!state) return;

  const lock = bet * 2;

  // 檢查餘額足夠鎖倉
  const before = await client.userCoinsCollection.findOne({
    userId: state.userId,
    guildId: state.guildId,
  });
  const balance = before?.totalCoins || 0;
  if (balance < lock) {
    return interaction.followUp({
      content: `${MONEY_EMOJI} 餘額不足以鎖倉 ${lock.toLocaleString()}（下注 2×），目前 ${balance.toLocaleString()}。請改下小一點或按「不補」棄權。`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const lockResult = await grantCoins(client, {
    userId: state.userId,
    guildId: state.guildId,
    username: state.username,
    amount: -lock,
    source: "bet",
    member: interaction.member,
    meta: {
      game: "dragonGate",
      gameId,
      ante: state.ante,
      bet,
      lock,
      stage: "lock",
    },
  });
  if (!lockResult) {
    return interaction.followUp({
      content: "🔧 鎖倉失敗，請稍後再試。",
      flags: MessageFlags.Ephemeral,
    });
  }
  let balanceAfter = lockResult.doc?.totalCoins ?? balance - lock;

  const next = shoot(state, bet);

  const ttlSec = cfg.gameTtlSeconds ?? 300;
  const now = new Date();
  await client.dragonGateGamesCollection.updateOne(
    { _id: state._id, status: "awaitingChoice" },
    {
      $set: {
        bet: next.bet,
        lock: next.lock,
        deck: next.deck,
        thirdCard: next.thirdCard,
        status: next.status,
        result: next.result,
        payout: next.payout,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + ttlSec * 1000),
      },
    }
  );

  if (next.status === "settled" && next.payout > 0) {
    const payoutResult = await grantCoins(client, {
      userId: state.userId,
      guildId: state.guildId,
      username: state.username,
      amount: next.payout,
      source: "payout",
      member: interaction.member,
      meta: {
        game: "dragonGate",
        result: next.result,
        gameId,
        ante: state.ante,
        bet: next.bet,
        lock: next.lock,
        multiplier: next.multiplier,
      },
    });
    balanceAfter = payoutResult?.doc?.totalCoins ?? balanceAfter;
  }

  const payload = await renderMessage(
    { ...next, gameId, userId: state.userId },
    {
      username: state.username,
      balance: balanceAfter,
      userId: state.userId,
      avatarURL: interaction.user.displayAvatarURL(),
    }
  );
  await interaction.editReply({ ...payload, attachments: [] });
  trackSuccess("dragonGate-button");
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["dg_"] as const;

export = Object.assign(handleDragonGateButton, { customIdPrefixes });
