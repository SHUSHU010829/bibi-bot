// 深挖結果訊息上「🔮 再挖一次」按鈕處理器。
//
// 按鈕 customId = deepmine_again_<ownerId>（見 commands/mining/deepMine.js）。
// 比照挖礦 / 釣魚的「再來一次」：用 deferReply 另發一則全新的深挖結果訊息，
// 不覆蓋原本那則，讓每一次深挖紀錄都留在頻道裡。

import { MessageFlags } from "discord.js";

import { consume } from "../../utils/rateLimiter";
import { deferReplySafe } from "../../utils/safeAck";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import deepMineCommand = require("../../commands/mining/deepMine");
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";

const PREFIX = "deepmine_again_";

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

async function handleDeepMineButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith(PREFIX)) return;

    const ownerId = interaction.customId.slice(PREFIX.length);

    const rl = consume(interaction.user.id, "btn:deepMineAgain", {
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
        "🚫 這不是你的深挖！用 `/深挖` 開自己的～",
      );
      return;
    }

    if (!(await deferReplySafe(interaction))) return;

    await deepMineCommand.execute(client, interaction);
    trackSuccess("deepmine-again");
  } catch (err) {
    logger.error(
      {
        source: "deepmine-again",
        customId: interaction?.customId,
        err: errMessage(err),
        stack: errStack(err),
      },
      "再挖一次（深挖訊息按鈕）時出錯",
    );
    trackError("deepmine-again", err, { customId: interaction?.customId });
    await replyEphemeral(interaction, "🔧 再挖一次失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [PREFIX] as const;

export = Object.assign(handleDeepMineButton, { customIdPrefixes });
