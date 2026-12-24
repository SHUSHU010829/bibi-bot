// 鎮上任務板按鈕。customId = townquest_<ownerId>_<view|deliver|claim>
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as quests from "../../features/town/quests/questService";
import { QUEST_PREFIX, buildQuestBoard } from "../../features/town/quests/questView";
import { errorContainer, notOpenContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const DELIVER = { ok: "✅ 交出去了，酬勞入帳。", done: "❌ 今天已經交過了。", short: "❌ 數量不夠，出勤補一些再來。" } as const;
const CLAIM = { ok: "🎉 本週目標達成！", claimed: "❌ 本週領過了。", incomplete: "❌ 還沒達標。" } as const;

async function handleTownQuest(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton() || !interaction.customId.startsWith(QUEST_PREFIX)) return;
  const [ownerId, action] = interaction.customId.slice(QUEST_PREFIX.length).split("_");
  if (interaction.user.id !== ownerId) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的任務板", "只有開這個面板的人能按。", "打 /鎮 開自己的。")));
  }
  if (!canUseTown(interaction.user.id)) return interaction.reply(v2Ephemeral(notOpenContainer()));
  if (!consume(interaction.user.id, "btn:townquest", { windowMs: 1000, max: 1 }).allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }
  if (!(await deferUpdateSafe(interaction))) return;

  const actor = { userId: ownerId, guildId: interaction.guildId as string, username: interaction.user.username };
  try {
    let notice: string | undefined;
    if (action === "deliver") notice = DELIVER[await quests.deliverRequest(client, actor)];
    if (action === "claim") notice = CLAIM[await quests.claimWeekly(client, actor)];
    const board = await quests.getBoard(client, actor.userId, actor.guildId);
    await interaction.editReply(v2(buildQuestBoard(ownerId, board, notice)));
  } catch (error) {
    logger.error(`handleTownQuest ${action}:\n${error}\n${errStack(error)}`);
    await interaction
      .followUp(v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "重新打 /鎮 看目前狀態。")))
      .catch(() => {});
  }
}

handleTownQuest.customIdPrefixes = [QUEST_PREFIX];

export = handleTownQuest;
