// 搶紅包按鈕：customId = rp_grab_<gameId>。
// 用單一文件 aggregation-pipeline update 原子地分配一包，避免併發重複搶 / 超發。

import { MessageFlags } from "discord.js";
import { displayNameOf } from "../../utils/memberRoles";
import grantCoins = require("../../features/economy/grantCoins");
import { buildOpenPayload } from "../../features/casino/redPacket/render";
import { closeRedPacket } from "../../features/casino/redPacket/service";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import { consume } from "../../utils/rateLimiter";
import { errCode, errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";

async function ephemeral(interaction: ButtonInteraction, content: string) {
  try {
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  } catch (_) {
    /* noop */
  }
}

async function handleRedPacketButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    if (!interaction.customId?.startsWith("rp_grab_")) return;
    if (!client.redPacketGamesCollection) return;

    const gameId = interaction.customId.slice("rp_grab_".length);
    const userId = interaction.user.id;
    const username = displayNameOf(interaction.member, interaction.user.username);

    const rl = consume(userId, "btn:redPacket", { windowMs: 800, max: 1 });
    if (!rl.allowed) {
      try {
        await interaction.reply({
          content: `⏳ 手別抖，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (_) { /* noop */ }
      return;
    }

    try {
      await interaction.deferUpdate();
    } catch (deferErr) {
      if (errCode(deferErr) === 10062) return;
      throw deferErr;
    }

    const state = await client.redPacketGamesCollection.findOne({ gameId });
    if (!state) {
      return ephemeral(interaction, "🧧 這包紅包找不到了。");
    }
    if (state.status !== "open") {
      return ephemeral(interaction, "🧧 手慢了，紅包已經結束囉～");
    }
    if (state.hostUserId === userId) {
      return ephemeral(interaction, "🧧 自己發的紅包不能自己搶啦 ㄎㄎ");
    }
    if ((state.grabbers || []).some((g) => g.userId === userId)) {
      return ephemeral(interaction, "🧧 你已經搶過這包了，把機會留給別人～");
    }

    const updated = await client.redPacketGamesCollection.findOneAndUpdate(
      {
        gameId,
        status: "open",
        "grabbers.userId": { $ne: userId },
        $expr: { $lt: [{ $size: "$grabbers" }, "$totalCount"] },
      },
      [
        {
          $set: {
            grabbers: {
              $concatArrays: [
                "$grabbers",
                [
                  {
                    userId,
                    username,
                    amount: { $arrayElemAt: ["$shares", { $size: "$grabbers" }] },
                    at: "$$NOW",
                  },
                ],
              ],
            },
            updatedAt: "$$NOW",
          },
        },
      ],
      { returnDocument: "after" }
    );

    // findOneAndUpdate 在這版驅動直接回文件（沒有 .value 包裝）
    const next = updated;
    if (!next) {
      return ephemeral(interaction, "🧧 手慢了，紅包剛被搶光！");
    }

    const mine = next.grabbers.find((g) => g.userId === userId);
    const amount = mine?.amount || 0;

    if (amount > 0) {
      await grantCoins(client, {
        userId,
        guildId: next.guildId,
        username,
        avatarHash: interaction.user.avatar,
        amount,
        source: "payout",
        member: interaction.member,
        meta: { game: "redPacket", gameId, kind: "grab" },
      });
    }

    const isFull = next.grabbers.length >= next.totalCount;
    if (isFull) {
      await closeRedPacket(client, gameId, { reason: "emptied" });
    } else {
      await interaction.editReply(buildOpenPayload(next)).catch(() => {});
    }

    await ephemeral(
      interaction,
      "🧧 領取成功！金額會在紅包搶完或時間到後公布。"
    );
    trackSuccess("redpacket-button");
  } catch (error) {
    logger.error(
      {
        source: "redpacket-button",
        userId: interaction.user?.id,
        customId: interaction.customId,
        err: errMessage(error),
        stack: errStack(error),
      },
      "搶紅包按鈕處理失敗"
    );
    trackError("redpacket-button", error, { customId: interaction.customId });
    await ephemeral(interaction, "🔧 搶紅包失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["rp_grab_"] as const;

export = Object.assign(handleRedPacketButton, { customIdPrefixes });
