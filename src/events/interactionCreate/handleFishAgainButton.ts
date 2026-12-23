// 釣魚結果訊息上「🎣 再釣一次」按鈕處理器。
//
// 按鈕 customId = fish_again_<ownerId>_<location>（見 commands/fishing/fish.js）。
// location 延續玩家這一竿的釣場。比照賭場「再來一局」與挖礦「再挖一次」：
// 用 deferReply 另發一則全新的釣魚結果訊息，不覆蓋原本那則，讓每次釣魚
// 紀錄都留在頻道。若仍在冷卻，executeFish 會回傳冷卻畫面（含切換地點選單與
// CD 縮短券按鈕）。

import { MessageFlags } from "discord.js";

import { consume } from "../../utils/rateLimiter";
import { deferReplySafe } from "../../utils/safeAck";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import { fishing } from "../../config";
// 指令模組用 `export =`，必須整包 require 回來再取用（不能直接解構）。
import fishCommand = require("../../commands/fishing/fish");
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
const { parseFishAgainId, executeFish } = fishCommand;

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

async function handleFishAgainButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    const parsed = parseFishAgainId(interaction.customId);
    if (!parsed) return;
    const { ownerId } = parsed;
    let { location } = parsed;

    const rl = consume(interaction.user.id, "btn:fishAgain", {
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
        "🚫 這是別人的釣魚訊息按鈕，請呼叫自己的 /釣魚～",
      );
      return;
    }

    if (!fishing.locations?.[location as keyof typeof fishing.locations]) location = "stream";

    if (!(await deferReplySafe(interaction))) return;

    await executeFish(client, interaction, { location });
    trackSuccess("fish-again");
  } catch (err) {
    logger.error(
      {
        source: "fish-again",
        customId: interaction?.customId,
        err: errMessage(err),
        stack: errStack(err),
      },
      "再釣一次（釣魚訊息按鈕）時出錯",
    );
    trackError("fish-again", err, { customId: interaction?.customId });
    await replyEphemeral(interaction, "🔧 再釣一次失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [fishCommand.FISH_AGAIN_PREFIX] as const;

export = Object.assign(handleFishAgainButton, { customIdPrefixes });
