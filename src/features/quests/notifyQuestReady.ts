import { EmbedBuilder, MessageFlags } from "discord.js";
import type { Client } from "discord.js";
import * as questRewards from "./questRewards";
import * as questNotifyPref from "./questNotifyPref";
import * as notifyPrefs from "../notify/notifyPrefs";
import type { QuestHookCtx, QuestNotifyPayload } from "./types";
import logger = require("../../utils/logger");

// 任務剛達標（state: in_progress → ready）時的通知。
// 跟 notifyQuestClaim 不同：這時候錢還沒入帳，要請玩家自己到 /逼幣任務 按「💰 領取」。
const buildReadyEmbed = (
  quest: QuestNotifyPayload,
  { optOut = false }: { optOut?: boolean } = {},
): EmbedBuilder => {
  const tag = quest.period === "weekly" ? "📅 週常" : "🌞 每日";
  const embed = new EmbedBuilder()
    .setColor(0xffa726)
    .setTitle("✅ 任務完成！")
    .setDescription(
      `${tag} ・ **${quest.name}**\n` +
        `可領 ${questRewards.rewardText(quest)}\n` +
        `-# 用 \`/逼幣任務\` 點「💰 領取」即可入帳。`,
    );
  if (optOut) {
    embed.setFooter({ text: "不想再收到提醒？用 /設定 通知 即可關閉" });
  }
  return embed;
};

async function notifyQuestReady(
  client: Client,
  ctx: QuestHookCtx | null | undefined,
  quest: QuestNotifyPayload | null | undefined,
): Promise<void> {
  if (!quest) return;

  try {
    if (ctx?.interaction) {
      await ctx.interaction
        .followUp({
          embeds: [buildReadyEmbed(quest)],
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }

    const userId = ctx?.userId || ctx?.user?.id;
    const guildId = ctx?.guildId;
    if (!userId || !guildId) return;

    const enabled = await questNotifyPref.isDmEnabled(client, userId, guildId);
    if (!enabled) return;

    const masterOn = await notifyPrefs.isMasterEnabled(client, userId, guildId);
    if (!masterOn) return;

    // ctx.user 可能是 APIUser（member 來自 interaction 快取未命中的被動事件），它沒有 send()
    const ctxUser = ctx?.user;
    const user = ctxUser && "send" in ctxUser
      ? ctxUser
      : await client.users.fetch(userId).catch(() => null);
    if (!user) return;
    await user
      .send({ embeds: [buildReadyEmbed(quest, { optOut: true })] })
      .catch(() => {});
  } catch (e) {
    logger.error(`notifyQuestReady: ${e}`);
  }
}

export = notifyQuestReady;
