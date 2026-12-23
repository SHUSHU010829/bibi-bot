// 連續釣魚（批次）互動處理器。涵蓋四種互動：
//   1. 按鈕 fish_batch_<owner>_<location>       → 驗證解鎖/券/冷卻後跳「釣幾竿」彈窗
//   2. 彈窗 fish_batch_qty_<owner>_<location>   → 解析竿數 → runFishBatch 匯總結果
//   3. 按鈕 fish_batch_fix_<owner>_<location>   → 低耐久停止時，用背包材料修釣竿
//   4. 按鈕 fish_toolfix_<owner>_<tier>_<loc>   → 低耐久停止時，用維修工具修釣竿

import {
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} from "discord.js";

import { fishing, craft } from "../../config";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe } from "../../utils/safeAck";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import fishCmd = require("../../commands/fishing/fish");
import { getOrCreate, isBatchPassActive } from "../../features/mining/miningProfile";
import * as freeActions from "../../features/mining/freeActions";
import { repairRodWithMaterials, useRepairTool } from "../../features/mining/mineService";
import { materialLabel } from "../../features/mining/craftMaterials";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, ModalSubmitInteraction } from "discord.js";


// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
async function replyEphemeral(interaction: ButtonInteraction | ModalSubmitInteraction, content: string) {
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

async function replyEphemeralView(interaction: ButtonInteraction | ModalSubmitInteraction, container: ContainerBuilder) {
  const payload = {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  };
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload);
    } else {
      await interaction.reply(payload);
    }
  } catch (_) {
    /* noop */
  }
}

async function handleFishBatch(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction) {
  try {
    if (interaction.isButton()) {
      const batch = fishCmd.parseFishBatchId?.(interaction.customId);
      if (batch) return openBatchCountModal(client, interaction, batch);
      const fix = fishCmd.parseFishBatchRepairId?.(interaction.customId);
      if (fix) return doRodRepair(client, interaction, fix);
      const toolFix = fishCmd.parseFishBatchToolRepairId?.(interaction.customId);
      if (toolFix) return doRodToolRepair(client, interaction, toolFix);
      return;
    }
    if (interaction.isModalSubmit()) {
      const batchModal = fishCmd.parseFishBatchModalId?.(interaction.customId);
      if (batchModal) return submitBatchCount(client, interaction, batchModal);
      return;
    }
  } catch (err) {
    logger.error(
      {
        source: "fish-batch",
        customId: interaction?.customId,
        err: errMessage(err),
        stack: errStack(err),
      },
      "連續釣魚互動處理失敗",
    );
    trackError("fish-batch", err, { customId: interaction?.customId });
    await replyEphemeral(interaction, "🔧 連續釣魚失敗，請呼叫舒舒！");
  }
};

async function doRodRepair(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction, { ownerId, location }: { ownerId: string; location: string }) {
  if (interaction.user.id !== ownerId) {
    return replyEphemeral(interaction, "🚫 這不是你的釣竿。");
  }
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

  const result = await repairRodWithMaterials(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });

  if (!result.ok) {
    if (result.reason === "insufficient") {
      const lines = (result.missing || []).map(
        (m) => `${materialLabel(m.mat, m.need)}（你有 ${m.have}，還缺 ${m.need - m.have}）`,
      );
      const errC = new ContainerBuilder()
        .setAccentColor(0xe74c3c)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent("# ❌ 材料不足，無法修理釣竿"))
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join("\n")))
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent("-# 去挖礦/釣魚補材料，或手動釣最後一竿再合成新的。"),
        );
      return interaction
        .editReply({ components: [errC], flags: MessageFlags.IsComponentsV2 })
        .catch(() => {});
    }
    const messages = {
      no_rod: "🎣 竹釣竿不需要修理，先合成一支碳纖釣竿以上。",
      no_recipe: "🔧 這支釣竿沒有可用的修理配方。",
      already_full: "🎣 你的釣竿耐久已經是滿的。",
    };
    return replyEphemeral(interaction, messages[result.reason as keyof typeof messages] || "🔧 修理失敗，請稍後再試。");
  }

  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("# 🛠️ 釣竿已用材料修好"),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `釣竿耐久：**${result.durabilityAfter} / ${result.maxDurability}**`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("-# 修好了！點下方繼續連續釣魚。"),
    )
    .addActionRowComponents(continueFishingRow(interaction.user.id, location));

  await interaction
    .editReply({ components: [container], flags: MessageFlags.IsComponentsV2 })
    .catch(() => {});
  trackSuccess("fish-batch-repair");
}

function continueFishingRow(userId: string, location: string) {
  const loc = fishing?.locations?.[location as keyof typeof fishing.locations] ? location : "stream";
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${fishCmd.FISH_BATCH_PREFIX}${userId}_${loc}`)
      .setLabel("連續釣魚")
      .setEmoji("🔁")
      .setStyle(ButtonStyle.Primary),
  );
}

// 用維修工具原地修釣竿（跟鎬子共用同一批工具，只是 target 換成 rod）。
async function doRodToolRepair(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction, { ownerId, tier, location }: { ownerId: string; tier: string; location: string }) {
  if (interaction.user.id !== ownerId) {
    return replyEphemeral(interaction, "🚫 這不是你的釣竿。");
  }
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

  const result = await useRepairTool(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    tier,
    target: "rod",
  });

  if (!result.ok) {
    const toolName = craft?.repairTools?.[tier as keyof typeof craft.repairTools]?.name || "維修工具";
    const err = {
      no_tool: {
        title: "❌ 沒有維修工具",
        body: `你手上已經沒有 **${toolName}** 了。`,
        hint: "改用背包材料修理，或到 `/合成` 打一張新的維修工具。",
      },
      no_rod: {
        title: "❌ 沒有可修的釣竿",
        body: "竹釣竿不需要修復。",
        hint: "先到 `/合成` 打一支碳纖釣竿以上。",
      },
      max_too_low: {
        title: "❌ 釣竿耐久上限過低",
        body: `目前上限 **${result.maxDurability}**，用這張會降到 **${result.after}**。`,
        hint: "改用上限不降的密銀以上工具，或走材料修理。",
      },
      retry: { title: "⚠️ 操作衝突", body: "剛剛有另一筆操作卡到，請再按一次。", hint: "" },
    }[result.reason] || {
      title: "🔧 修理失敗",
      body: "請再試一次，若持續發生請呼叫舒舒。",
      hint: "",
    };
    const errC = new ContainerBuilder()
      .setAccentColor(0xe74c3c)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${err.title}`))
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(err.body));
    if (err.hint) {
      errC.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${err.hint}`));
    }
    return interaction
      .editReply({ components: [errC], flags: MessageFlags.IsComponentsV2 })
      .catch(() => {});
  }

  const maxDelta = result.def.maxDelta || 0;
  const deltaLine = maxDelta
    ? `\n-# 這張工具讓耐久上限 ${maxDelta > 0 ? `+${maxDelta}` : maxDelta}`
    : "";
  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🛠️ 已用 ${result.def.name} 修好釣竿`),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `釣竿耐久：**${result.durabilityAfter} / ${result.maxAfter}**${deltaLine}\n` +
          `${result.def.emoji || "🔧"} ${result.def.name} 剩餘 **${result.toolsLeft}** 個`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("-# 修好了！點下方繼續連續釣魚。"),
    )
    .addActionRowComponents(continueFishingRow(interaction.user.id, location));

  await interaction
    .editReply({ components: [container], flags: MessageFlags.IsComponentsV2 })
    .catch(() => {});
  trackSuccess("fish-batch-tool-repair");
}

async function openBatchCountModal(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction, { ownerId, location }: { ownerId: string; location: string }) {
  if (interaction.user.id !== ownerId) {
    return replyEphemeral(interaction, "🚫 這是別人的釣魚訊息按鈕，請呼叫自己的 /釣魚～");
  }

  const rl = consume(interaction.user.id, "btn:fishBatch", { windowMs: 1500, max: 1 });
  if (!rl.allowed) {
    return replyEphemeral(interaction, `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`);
  }

  const loc = fishing?.locations?.[location as keyof typeof fishing.locations] ? location : "stream";
  const profile = await getOrCreate(client, interaction.user.id, interaction.guildId as string);

  const unlockLevel = fishCmd.batchUnlockLevel();
  if (unlockLevel > 0 && !isBatchPassActive(profile)) {
    const userLevel = await client.userLevelsCollection
      ?.findOne({ userId: interaction.user.id, guildId: interaction.guildId as string })
      .catch(() => null);
    const lvl = userLevel?.level ?? 0;
    if (lvl < unlockLevel) {
      return replyEphemeralView(
        interaction,
        fishCmd.buildBatchLockedView(unlockLevel, lvl, profile.batch_pass_count || 0),
      );
    }
  }

  // 需要「至少一種能跨過冷卻的資源」才有連續的意義：CD 縮短券，或訂閱者今日剩餘的免冷卻次數。
  // 實際能釣幾竿由 fishBatch 逐竿夾住（優先吃免冷卻次數，用完才扣券）。
  const tickets = profile.cd_ticket_count || 0;
  const free = freeActions.resolve("fish", profile, interaction.member);
  if (tickets < 1 && free.left < 1) {
    return replyEphemeralView(interaction, fishCmd.buildBatchNoTicketView(free));
  }

  const maxCount = fishing?.batch?.maxCount || 1;
  return (interaction as ButtonInteraction).showModal(
    fishCmd.buildBatchCountModal({ ownerId: interaction.user.id, location: loc, maxCount }),
  );
}

async function submitBatchCount(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction, { ownerId, location }: { ownerId: string; location: string }) {
  if (interaction.user.id !== ownerId) {
    return replyEphemeral(interaction, "🚫 這不是你的連續釣魚。");
  }
  const raw = ((interaction as ModalSubmitInteraction).fields.getTextInputValue("count") || "").trim();
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    return replyEphemeral(interaction, `❌ 竿數無效：「${raw}」。請輸入正整數。`);
  }
  const loc = fishing?.locations?.[location as keyof typeof fishing.locations] ? location : "stream";
  if (!(await deferReplySafe(interaction))) return;
  await fishCmd.runFishBatch(client, interaction, { location: loc, count: n });
  trackSuccess("fish-batch");
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  fishCmd.FISH_BATCH_PREFIX, fishCmd.FISH_BATCH_MODAL_PREFIX,
  fishCmd.FISH_BATCH_REPAIR_PREFIX, fishCmd.FISH_BATCH_TOOL_REPAIR_PREFIX,
] as const;

export = Object.assign(handleFishBatch, { customIdPrefixes });
