import { EmbedBuilder, MessageFlags } from "discord.js";
import type { Client } from "discord.js";
import * as questRewards from "./questRewards";
import * as questNotifyPref from "./questNotifyPref";
import * as notifyPrefs from "../notify/notifyPrefs";
import type { QuestHookCtx, QuestNotifyPayload } from "./types";
import logger = require("../../utils/logger");

// 獎勵文字（金幣 + 道具）走 questRewards.rewardText；標題／footer 用 🪙 文字。
// optOut：被動任務的 DM 才附「如何關閉提醒」的 footer；ephemeral 私人回覆不附。
const buildClaimEmbed = (
  claimed: QuestNotifyPayload,
  { optOut = false }: { optOut?: boolean } = {},
): EmbedBuilder => {
  const tag = claimed.period === "weekly" ? "📅 週常" : "🌞 每日";
  const embed = new EmbedBuilder()
    .setColor(0xfee75c)
    .setTitle("🪙 任務完成！")
    .setDescription(
      `${tag} ・ **${claimed.name}**\n自動入帳 ${questRewards.rewardText(claimed)}`,
    );
  if (optOut) {
    embed.setFooter({ text: "不想再收到提醒？用 /設定 通知 即可關閉" });
  }
  return embed;
};

async function notifyQuestClaim(
  client: Client,
  ctx: QuestHookCtx | null | undefined,
  claimed: QuestNotifyPayload | null | undefined,
): Promise<void> {
  if (!claimed) return;

  try {
    // 與挖礦任務同步：指令觸發的任務一律以 ephemeral 私人回覆（只有本人看得到）。
    if (ctx?.interaction) {
      await ctx.interaction
        .followUp({
          embeds: [buildClaimEmbed(claimed)],
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }

    // 沒有 interaction 的被動事件（發言／語音／表情、grantCoins 賭博／股市）：
    // 預設私訊通知；玩家可在 /逼幣任務 或 /設定 通知 關閉「完成 DM 通知」。
    const userId = ctx?.userId || ctx?.user?.id;
    const guildId = ctx?.guildId;
    if (!userId || !guildId) return;

    const enabled = await questNotifyPref.isDmEnabled(client, userId, guildId);
    if (!enabled) return;

    // 通知總開關關閉時，連被動任務 DM 也一併靜音。
    const masterOn = await notifyPrefs.isMasterEnabled(client, userId, guildId);
    if (!masterOn) return;

    // ctx.user 可能是 APIUser（member 來自 interaction 快取未命中的被動事件），它沒有 send()
    const ctxUser = ctx?.user;
    const user = ctxUser && "send" in ctxUser
      ? ctxUser
      : await client.users.fetch(userId).catch(() => null);
    if (!user) return;
    await user
      .send({ embeds: [buildClaimEmbed(claimed, { optOut: true })] })
      .catch(() => {});
  } catch (e) {
    logger.error(`notifyQuestClaim: ${e}`);
  }
}

export = notifyQuestClaim;
