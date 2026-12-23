// 挖礦成功訊息上「⛏️ 再挖一次」按鈕處理器。
//
// 按鈕 customId = mine_again_<ownerId>（見 commands/mining/mine.js）。
// 比照賭場「再來一局」：用 deferReply 另發一則全新的挖礦結果訊息，
// 不覆蓋原本那則，讓每一次挖礦紀錄都留在頻道裡。若仍在冷卻，
// executeMine 會回傳冷卻畫面（含 CD 縮短券按鈕），無需另外處理。

import { MessageFlags } from "discord.js";

import { consume } from "../../utils/rateLimiter";
import { deferReplySafe } from "../../utils/safeAck";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
// 指令模組用 `export =`，必須整包 require 回來再取用（不能直接解構）。
import mineCommand = require("../../commands/mining/mine");
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
const { parseMineAgainId, executeMine } = mineCommand;

async function replyEphemeral(interaction: ButtonInteraction, content: string) {
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
  } catch (_) {
    /* noop */
  }
}

async function handleMineAgainButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    const parsed = parseMineAgainId(interaction.customId);
    if (!parsed) return;
    const { ownerId } = parsed;

    const rl = consume(interaction.user.id, "btn:mineAgain", {
      windowMs: 1500,
      max: 1,
    });
    if (!rl.allowed) {
      await replyEphemeral(
        interaction,
        `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
      );
      return;
    }

    if (interaction.user.id !== ownerId) {
      await replyEphemeral(
        interaction,
        "🚫 這是別人的挖礦訊息按鈕，請呼叫自己的 /挖礦～",
      );
      return;
    }

    if (!(await deferReplySafe(interaction))) return;

    await executeMine(client, interaction, { allowOverflow: false });
    trackSuccess("mine-again");
  } catch (err) {
    logger.error(
      {
        source: "mine-again",
        customId: interaction?.customId,
        err: errMessage(err),
        stack: errStack(err),
      },
      "再挖一次（挖礦訊息按鈕）時出錯",
    );
    trackError("mine-again", err, { customId: interaction?.customId });
    await replyEphemeral(interaction, "🔧 再挖一次失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [mineCommand.MINE_AGAIN_PREFIX] as const;

export = Object.assign(handleMineAgainButton, { customIdPrefixes });
