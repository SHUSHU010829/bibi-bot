// 歸鎮禮。customId = comeback_<ownerId>_<view|solo|friend|tell|guild>
import { MessageFlags } from "discord.js";
import type { Client, Interaction, UserSelectMenuInteraction } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as comeback from "../../features/town/comeback/comebackService";
import { cfg } from "../../features/town/comeback/comebackRules";
import { COMEBACK_PREFIX, buildIntro, buildProgress, helloText } from "../../features/town/comeback/comebackView";
import { errorContainer, notOpenContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import { ensureThread } from "../../features/guildClub/guildClubChat";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const PROBLEMS = {
  not_eligible: () => errorContainer("現在不能領", `歸鎮禮給停玩 ${cfg().awayDays} 天以上的人，每 ${cfg().cooldownDays} 天最多領一次。`, "可能已經領過了，重新打 /鎮 看看。"),
  friend_inactive: () => errorContainer("這位朋友最近沒在玩", `敘舊包要指名近 ${cfg().friendActiveDays} 天玩過的人。`, "換一位，或選獨行包。"),
  friend_taken: () => errorContainer("這位朋友最近被指名過了", `同一位朋友每 ${cfg().friendCooldownDays} 天只能被指名一次。`, "換一位，或選獨行包。"),
};

const CANNOT_SEND = () => errorContainer("發不出去", "我沒辦法在那裡說話。", "換個頻道再打 /鎮 試試。");

function friendProblem(interaction: UserSelectMenuInteraction) {
  const friend = interaction.users.first()!;
  if (friend.id === interaction.user.id) return errorContainer("不能指名自己", "敘舊包要兩個人一起完成。", "選一位朋友，或選獨行包。");
  if (friend.bot) return errorContainer("不能指名機器人", "機器人不會跟你去遠征。", "選一位朋友，或選獨行包。");
  return null;
}

const clubOf = async (client: Client, userId: string, guildId: string) => {
  const membership = await client.guildClubMembersCollection.findOne({ userId, guildId });
  return membership
    ? client.guildsClubCollection.findOne({ guild_club_id: membership.guild_club_id, disbanded_at: null })
    : null;
};

async function handleComeback(client: Client, interaction: Interaction) {
  if (!interaction.isButton() && !interaction.isUserSelectMenu()) return;
  if (!interaction.customId.startsWith(COMEBACK_PREFIX)) return;
  const [ownerId, action] = interaction.customId.slice(COMEBACK_PREFIX.length).split("_");
  if (interaction.user.id !== ownerId) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的歸鎮禮", "只有本人能按。", "打 /鎮 開自己的。")));
  }
  if (!canUseTown(ownerId)) return interaction.reply(v2Ephemeral(notOpenContainer()));
  if (!consume(ownerId, "btn:comeback", { windowMs: 1000, max: 1 }).allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }
  if (!(await deferUpdateSafe(interaction))) return;

  const guildId = interaction.guildId as string;
  try {
    let notice: string | undefined;
    if (action === "solo" || interaction.isUserSelectMenu()) {
      const problem = interaction.isUserSelectMenu() ? friendProblem(interaction) : null;
      if (problem) return await interaction.followUp(v2Ephemeral(problem));
      const friend = interaction.isUserSelectMenu() ? interaction.values[0] : undefined;
      const result = await comeback.claim(client, ownerId, guildId, friend);
      if (!result.ok) return await interaction.followUp(v2Ephemeral(PROBLEMS[result.reason]()));
      notice = `✅ 裝備修好了，生命藥水（中）+${cfg().potions}${friend ? "。在 /鎮 的「遠征」找朋友接棒" : "，獨行包也放進遠征道具了"}。`;
    }

    const club = await clubOf(client, ownerId, guildId);
    if (action === "tell" || action === "guild") {
      const thread = action === "guild" ? await ensureThread(client, club) : null;
      const target = action === "guild" ? thread : interaction.channel;
      if (!target?.isSendable()) {
        return await interaction.followUp(v2Ephemeral(CANNOT_SEND()));
      }
      const flag = action === "tell" ? "announced" : "guild_told";
      const state = await comeback.markTold(client, ownerId, guildId, flag);
      if (state) {
        const sent = await target
          .send({ content: helloText(ownerId, state), allowedMentions: { users: state.friend ? [state.friend] : [] } })
          .catch(() => null);
        if (!sent) {
          await comeback.unmarkTold(client, ownerId, guildId, flag);
          return await interaction.followUp(v2Ephemeral(CANNOT_SEND()));
        }
        notice = "👋 說出去了。";
      }
    }

    const { status, gifts } = await comeback.sync(client, ownerId, guildId);
    if (status) {
      const lines = [notice, ...gifts].filter(Boolean).join("\n");
      return await interaction.editReply(v2(buildProgress(ownerId, status, { notice: lines || undefined, inClub: !!club })));
    }
    if (await comeback.isEligible(client, ownerId, guildId)) {
      return await interaction.editReply(v2(buildIntro(ownerId, await comeback.equipment(client, ownerId, guildId))));
    }
    await interaction.followUp(v2Ephemeral(PROBLEMS.not_eligible()));
  } catch (error) {
    logger.error(`handleComeback ${action}:\n${error}\n${errStack(error)}`);
    await interaction
      .followUp(v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "重新打 /鎮 看目前狀態。")))
      .catch(() => {});
  }
}

handleComeback.customIdPrefixes = [COMEBACK_PREFIX];

export = handleComeback;
