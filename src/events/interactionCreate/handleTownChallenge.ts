// 挑戰出勤與週排行按鈕。
// townch_<ownerId>_<view|start|go|stop>_<趟次>_<深度>、townrank_<ownerId>_view
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as challenge from "../../features/town/challenge/challengeService";
import { CHALLENGE_PREFIX, buildChallenge } from "../../features/town/challenge/challengeView";
import { standings } from "../../features/town/ranks/rankService";
import { buildRanks } from "../../features/town/ranks/rankView";
import { errorContainer, notOpenContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const RANK_PREFIX = "townrank_";

async function handleTownChallenge(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const prefix = [CHALLENGE_PREFIX, RANK_PREFIX].find((p) => interaction.customId.startsWith(p));
  if (!prefix) return;
  const [ownerId, action, used, depth] = interaction.customId.slice(prefix.length).split("_");
  if (interaction.user.id !== ownerId) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的面板", "只有開這個面板的人能按。", "打 /鎮 開自己的。")));
  }
  if (!canUseTown(interaction.user.id)) return interaction.reply(v2Ephemeral(notOpenContainer()));
  if (!consume(interaction.user.id, "btn:townch", { windowMs: 1000, max: 2 }).allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }
  if (!(await deferUpdateSafe(interaction))) return;

  const guildId = interaction.guildId as string;
  try {
    if (prefix === RANK_PREFIX) {
      await interaction.editReply(v2(buildRanks(ownerId, await standings(client, guildId))));
      return;
    }
    let notice: string | undefined;
    if (action === "start" && !(await challenge.start(client, ownerId, guildId))) {
      notice = "❌ 沒辦法開始：這週用完了，或上一趟還沒結束。";
    }
    if (action === "go") {
      const step = await challenge.deeper(client, ownerId, guildId, Number(used), Number(depth));
      if (step.ok && step.failed) notice = `💥 翻車了，這趟的 ${step.lost} 分沒了。`;
    }
    if (action === "stop") {
      const score = await challenge.bank(client, ownerId, guildId, Number(used), Number(depth));
      if (score !== null) notice = `✅ 收手，記下 ${score} 分。`;
    }
    const state = await challenge.getState(client, ownerId, guildId);
    await interaction.editReply(v2(buildChallenge(ownerId, state, notice)));
  } catch (error) {
    logger.error(`handleTownChallenge ${action}:\n${error}\n${errStack(error)}`);
    await interaction
      .followUp(v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "重新打 /鎮 看目前狀態。")))
      .catch(() => {});
  }
}

handleTownChallenge.customIdPrefixes = [CHALLENGE_PREFIX, RANK_PREFIX];

export = handleTownChallenge;
