// 俄羅斯輪盤按鈕：rr_join_<gameId> / rr_start_<gameId> / rr_cancel_<gameId>。

import { MessageFlags } from "discord.js";
import { displayNameOf } from "../../utils/memberRoles";
import { MONEY_EMOJI } from "../../constants/coin";
import grantCoins = require("../../features/economy/grantCoins");
import { buildWaitingPayload } from "../../features/casino/russianRoulette/render";
import { startGame, cancelAndRefund } from "../../features/casino/russianRoulette/service";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";

async function ephemeral(interaction: ButtonInteraction, content: string) {
  try {
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  } catch (_) {
    /* noop */
  }
}

async function handleRussianRouletteButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    const id = interaction.customId || "";
    if (!/^rr_(join|start|cancel)_/.test(id)) return;
    if (!client.russianRouletteGamesCollection) return;

    const action = id.startsWith("rr_join_")
      ? "join"
      : id.startsWith("rr_start_")
        ? "start"
        : "cancel";
    const gameId = id.slice(`rr_${action}_`.length);
    const userId = interaction.user.id;
    const username = displayNameOf(interaction.member, interaction.user.username);

    const rl = consume(userId, "btn:russianRoulette", { windowMs: 800, max: 1 });
    if (!rl.allowed) {
      try {
        await interaction.reply({
          content: `⏳ 慢一點，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (_) { /* noop */ }
      return;
    }

    if (!(await deferUpdateSafe(interaction))) return;

    const state = await client.russianRouletteGamesCollection.findOne({ gameId });
    if (!state) return ephemeral(interaction, "🔫 這桌找不到了。");
    if (state.status !== "waiting") {
      return ephemeral(interaction, "🔫 這桌已經開轉或結束了。");
    }

    if (action === "start" || action === "cancel") {
      if (userId !== state.hostUserId) {
        return ephemeral(interaction, "🔫 只有開桌的莊家能開轉 / 取消這桌。");
      }
      if (action === "start") {
        const r = await startGame(client, gameId);
        if (!r.ok) return ephemeral(interaction, "🔫 開轉失敗或已結束。");
        return trackSuccess("russianroulette-button");
      }
      await cancelAndRefund(client, gameId, { reason: "cancelled" });
      return trackSuccess("russianroulette-button");
    }

    // join
    if (state.players.some((p) => p.userId === userId)) {
      return ephemeral(interaction, "🔫 你已經在這桌了！");
    }
    if (state.players.length >= state.maxPlayers) {
      return ephemeral(interaction, "🔫 滿桌了，等下一局吧～");
    }

    const before = await client.userCoinsCollection.findOne({ userId, guildId: state.guildId });
    const balance = before?.totalCoins || 0;
    if (balance < state.ante) {
      return ephemeral(
        interaction,
        `${MONEY_EMOJI} 餘額不足！加入要押 **${state.ante.toLocaleString()}**，你只有 **${balance.toLocaleString()}**。`
      );
    }

    const updated = await client.russianRouletteGamesCollection.findOneAndUpdate(
      {
        gameId,
        status: "waiting",
        "players.userId": { $ne: userId },
        $expr: { $lt: [{ $size: "$players" }, "$maxPlayers"] },
      },
      {
        $push: { players: { userId, username, ante: state.ante } },
        $set: { updatedAt: new Date() },
      },
      { returnDocument: "after" }
    );
    // findOneAndUpdate 在這版驅動直接回文件（沒有 .value 包裝）
    const next = updated;
    if (!next) {
      return ephemeral(interaction, "🔫 來晚一步，滿桌或已開轉了。");
    }

    await grantCoins(client, {
      userId,
      guildId: state.guildId,
      username,
      avatarHash: interaction.user.avatar,
      amount: -state.ante,
      source: "bet",
      member: interaction.member,
      meta: { game: "russianRoulette", gameId, kind: "ante" },
    });

    await interaction.editReply(buildWaitingPayload(next)).catch(() => {});
    await ephemeral(interaction, `🔫 你加入了！押了 **${state.ante.toLocaleString()}** ${MONEY_EMOJI}，等莊家開轉。`);
    trackSuccess("russianroulette-button");
  } catch (error) {
    logger.error(
      {
        source: "russianroulette-button",
        userId: interaction.user?.id,
        customId: interaction.customId,
        err: errMessage(error),
        stack: errStack(error),
      },
      "俄羅斯輪盤按鈕處理失敗"
    );
    trackError("russianroulette-button", error, { customId: interaction.customId });
    await ephemeral(interaction, "🔧 操作失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["rr_join_", "rr_start_", "rr_cancel_"] as const;

export = Object.assign(handleRussianRouletteButton, { customIdPrefixes });
