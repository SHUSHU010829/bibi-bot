// /逼幣任務 介面下方「領錢」按鈕處理器。
//
// 按鈕 customId = questclaim_<userId>（見 features/quests/questClaimButton.js）。
// 確認本人後補領所有「待入帳」獎勵，就地重繪任務面板，
// 並私訊（followUp）回報這次領到的明細。

import { MessageFlags } from "discord.js";

import { deferUpdateSafe } from "../../utils/safeAck";
import { consume } from "../../utils/rateLimiter";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import { questSystem } from "../../config";
import * as questService from "../../features/quests/questService";
import * as questClaimButton from "../../features/quests/questClaimButton";
import { buildQuestContainer } from "../../features/quests/questView";
import * as questRewards from "../../features/quests/questRewards";
import { COIN_EMOJI } from "../../constants/coin";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";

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

async function handleQuestClaimButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    const parsed = questClaimButton.parseCustomId(interaction.customId);
    if (!parsed) return;
    const { userId: ownerId } = parsed;

    const rl = consume(interaction.user.id, "btn:questClaim", {
      windowMs: 2000,
      max: 1,
    });
    if (!rl.allowed) {
      await replyEphemeral(
        interaction,
        `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`
      );
      return;
    }

    // 只有本人能操作自己 /逼幣任務 上的按鈕
    if (interaction.user.id !== ownerId) {
      await replyEphemeral(
        interaction,
        "🚫 這是別人的任務面板，請呼叫自己的 /逼幣任務～"
      );
      return;
    }

    if (!questSystem?.enabled || !client.questProgressCollection) {
      await replyEphemeral(interaction, "🔧 任務系統尚未啟動，請聯絡舒舒！");
      return;
    }

    // 先確認互動，避免後續 DB 操作超過 3 秒 token 視窗
    if (!(await deferUpdateSafe(interaction))) return;

    const result = await questService.claimAll(
      client,
      interaction.user.id,
      interaction.guildId as string,
      interaction.member,
      interaction.user.username
    );

    // 就地重繪整個任務面板（含按鈕最新狀態）
    const container = await buildQuestContainer(
      client,
      interaction.user.id,
      interaction.guildId as string
    );
    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });

    if (!result.claimed || result.claimed.length === 0) {
      await replyEphemeral(
        interaction,
        "📭 目前沒有可領的任務獎勵～去完成任務後再回來按一鍵領取。"
      );
      return;
    }

    const lines = result.claimed.map((q) => {
      const tag = q.period === "weekly" ? "📅 週常" : "🌞 每日";
      return `${tag} ・ **${q.name}** ・ ${questRewards.rewardText(q)}`;
    });
    const summaryParts = [`**+${result.total.toLocaleString()}** ${COIN_EMOJI}`];
    for (const [key, qty] of Object.entries(result.itemTotals || {})) {
      summaryParts.push(`**${questRewards.itemRewardLabel(key)} ×${qty}**`);
    }
    if (result.milestones?.length) {
      for (const m of result.milestones) {
        lines.push(
          `🎁 里程碑達成 **${m.name}**（完成 ${m.count} 個任務）→ ${questRewards.rewardText(
            { rewardItems: m.rewardItems }
          )}`
        );
      }
    }
    await replyEphemeral(
      interaction,
      `${COIN_EMOJI} 共補領 **${result.claimed.length}** 筆 ・ ${summaryParts.join(
        " + "
      )}\n${lines.join("\n")}`
    );
    trackSuccess("quest-claim-button");
  } catch (err) {
    logger.error(
      {
        source: "quest-claim-button",
        customId: interaction?.customId,
        err: errMessage(err),
        stack: errStack(err),
      },
      "領錢按鈕處理時出錯"
    );
    trackError("quest-claim-button", err, {
      customId: interaction?.customId,
    });
    await replyEphemeral(interaction, "🔧 領取失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [`${questClaimButton.CUSTOM_ID_PREFIX}_`] as const;

export = Object.assign(handleQuestClaimButton, { customIdPrefixes });
