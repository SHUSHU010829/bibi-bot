import { MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder } from "discord.js";

import { reminder as cfg } from "../../config";
import { buildDeliveryContainer, buildGroupMessage, ts } from "./reminderView";
import { errCode, errMessage } from "../../utils/errorInfo";
import type { Client, SendableChannels, TextChannel } from "discord.js";
import type * as reminderService from "./reminderService";
import type { ReminderDoc } from "../../types/db";
import logger = require("../../utils/logger");

const CANNOT_DM = 50007;

/** processJob 回傳的 deliver 事件（見 reminderService.processJob） */
type DeliveryPayload = Extract<
  Awaited<ReturnType<typeof reminderService.processJob>>,
  { type: "deliver" }
>;
type GroupMessageState = "active" | "ended" | "cancelled";

// 私訊優先；對方關閉私訊時（且設定允許）退回建立提醒的頻道 @ 本人。
export async function sendDelivery(client: Client, d: DeliveryPayload) {
  const userId = d.participant.userId;
  const guildName = client.guilds.cache.get(d.reminder.guildId)?.name;
  const user = await client.users.fetch(userId).catch(() => null);
  if (user) {
    try {
      await user.send({
        components: [buildDeliveryContainer(d, { guildName })],
        flags: MessageFlags.IsComponentsV2,
      });
      return "dm";
    } catch (e) {
      if (errCode(e) !== CANNOT_DM) {
        logger.warn(`[REMINDER] 私訊失敗 ${d.reminder._id}/${userId}：${errMessage(e) || e}`);
      }
    }
  }
  if (!cfg?.dmFallbackToChannel || !d.reminder.channelId) return null;
  const ch = await client.channels.fetch(d.reminder.channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return null;
  // isTextBased() 窄化後仍含沒有 send 的 PartialGroupDMChannel
  const channel = ch as SendableChannels;
  return channel
    .send({
      components: [buildDeliveryContainer(d, { fallback: true })],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { users: [userId] },
    })
    .then(() => "channel")
    .catch((e) => {
      logger.warn(`[REMINDER] 頻道備援提醒失敗 ${d.reminder._id}：${e?.message || e}`);
      return null;
    });
}

export async function refreshGroupMessage(
  client: Client,
  rem: ReminderDoc,
  state: GroupMessageState = "active",
) {
  if (!rem?.channelId || !rem?.messageId) return;
  const channel = (await client.channels.fetch(rem.channelId).catch(() => null)) as TextChannel | null;
  const message = await channel?.messages?.fetch(rem.messageId).catch(() => null);
  if (!message) return;
  await message
    .edit({
      components: [buildGroupMessage(rem, state)],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    })
    .catch((e) => logger.warn(`[REMINDER] 更新揪團訊息失敗 ${rem._id}：${e?.message || e}`));
}

// 揪團到點時在原頻道喊一聲，@ 所有參加者（Discord 單則最多 100 個 user mention）。
export async function announceGroup(client: Client, rem: ReminderDoc, occurrenceAt: Date) {
  if (!cfg?.groupAnnounceInChannel || !rem.channelId || !rem.participants?.length) return;
  const ch = await client.channels.fetch(rem.channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return;
  const channel = ch as SendableChannels;
  const ids = rem.participants.map((p) => p.userId).slice(0, 100);
  const container = new ContainerBuilder()
    .setAccentColor(cfg?.colors?.due ?? 0xe67e22)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# 🔔 揪團時間到：${rem.title}`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `🕒 ${ts(occurrenceAt)}\n👥 ${ids.map((id) => `<@${id}>`).join(" ")}${
          rem.note ? `\n📝 ${rem.note}` : ""
        }`,
      ),
    );
  await channel
    .send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { users: ids },
      ...(rem.messageId ? { reply: { messageReference: rem.messageId, failIfNotExists: false } } : {}),
    })
    .catch((e) => logger.warn(`[REMINDER] 揪團到點播報失敗 ${rem._id}：${e?.message || e}`));
}
