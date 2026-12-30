import { registerCron } from "../../utils/cronRegistry";
import {
ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags
} from "discord.js";

import * as eventEngine from "../../features/event/eventEngine";
import { errCode, errMessage } from "../../utils/errorInfo";
import type { Client, SendableChannels } from "discord.js";
import { channelTargets, guildRoleId, isHomeGuild } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

// Phase S5 — 限時活動排程：每分鐘掃描設定檔，活動開始 / 結束時發一次公告。
//
// 去重：靠 EventAnnouncements 的 (eventId, phase, occurrence) unique index，
// occurrence 取該次視窗的開始 / 結束 epoch，使同一活動明年再跑視為不同實例。
// 結束公告設寬限窗（announceEndGraceMinutes），避免首次部署時把很久以前
// 結束的歷史活動也補一則公告。

const COLORS = { start: 0x9b59b6, end: 0x95a5a6 };

type EventDef = eventEngine.EventDef;

// 活動自己指定的頻道與身分組是主伺服器的，其他伺服器一律看各自的設定。
function resolveTargets(client: Client, event: EventDef) {
  return channelTargets(client, "seasonal").map(({ guildId, channelId }) => ({
    channelId: (isHomeGuild(guildId) && event.announceChannelId) || channelId,
    roleId: (isHomeGuild(guildId) && event.announceRoleId) || guildRoleId(guildId, "seasonal") || "",
  }));
}

// 嘗試標記某活動某階段已公告；回傳 true 表示「這次才標到（可以發）」。
async function claimAnnouncement(
  client: Client,
  eventId: string,
  phase: string,
  occurrence: number,
) {
  const col = client.eventAnnouncementsCollection;
  if (!col) return false; // 無 DB 不發，避免重複轟炸
  try {
    await col.insertOne({
      eventId,
      phase,
      occurrence,
      createdAt: new Date(),
    });
    return true;
  } catch (e) {
    if (errCode(e) === 11000) return false; // 已公告過
    logger.warn(`[EVENT] 公告去重寫入失敗 ${eventId}/${phase}: ${errMessage(e)}`);
    return false;
  }
}

// 兌換所比活動晚關時，結束公告要提醒玩家把囤貨換掉。
function exchangeReminder(event: EventDef) {
  const closeMs = eventEngine.exchangeEndMs(event);
  const { endMs } = eventEngine.eventWindow(event);
  if (!event.exchange?.length || closeMs == null || endMs == null || closeMs <= endMs) return "";
  return `\n\n🎁 手上還有限定物品嗎？\`/兌換所\` 開放到 <t:${Math.floor(closeMs / 1000)}:f>，別忘了來換！`;
}

async function sendAnnouncement(client: Client, event: EventDef, phase: string) {
  for (const target of resolveTargets(client, event)) await sendTo(client, event, phase, target);
}

async function sendTo(
  client: Client,
  event: EventDef,
  phase: string,
  { channelId, roleId: startRoleId }: { channelId: string; roleId: string },
) {
  const channel = (await client.channels.fetch(channelId).catch(() => null)) as SendableChannels | null;
  if (!channel?.isTextBased?.()) return;

  const isStart = phase === "start";
  const title = isStart
    ? `# 🎉 限時活動開始：${event.name}`
    : `# 🏁 活動結束：${event.name}`;
  const body = isStart
    ? event.announcementText || event.description || "活動開始囉！"
    : `感謝參與 **${event.name}**，本次活動已結束，限定加成與掉落已停止。${exchangeReminder(event)}`;

  // 開始公告 tag 身分組。Components v2 不能用 content 夾提及，改把 <@&id> 放進
  // TextDisplay，並在 allowedMentions 明確允許該身分組才會真的觸發通知。
  const roleId = isStart ? startRoleId : "";

  const container = new ContainerBuilder().setAccentColor(COLORS[phase as keyof typeof COLORS] || 0x9b59b6);
  if (roleId) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`<@&${roleId}>`));
  }
  container
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(title))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# <t:${Math.floor(Date.now() / 1000)}:R>　用 /狀態 查看生效中的加成`,
      ),
    );

  const payload: {
    components: ContainerBuilder[];
    flags: MessageFlags.IsComponentsV2;
    allowedMentions?: { roles: string[] };
  } = { components: [container], flags: MessageFlags.IsComponentsV2 };
  if (roleId) payload.allowedMentions = { roles: [roleId] };

  await channel
    .send(payload)
    .catch((e) => logger.warn(`[EVENT] 公告發送失敗 ${event.id}/${phase}: ${e.message}`));
}

async function announceOnce(
  client: Client,
  event: EventDef,
  phase: string,
  occurrence: number,
) {
  const claimed = await claimAnnouncement(client, event.id, phase, occurrence);
  if (!claimed) return false;
  await sendAnnouncement(client, event, phase);
  logger.info(`[EVENT] 已公告 ${event.id} ${phase}`);
  return true;
}

async function scanOnce(client: Client) {
  if (!eventEngine.isSystemEnabled()) return { announced: 0 };
  const now = Date.now();
  const graceMs = (eventEngine.cfg().announceEndGraceMinutes || 360) * 60 * 1000;
  let announced = 0;

  for (const event of eventEngine.allEvents()) {
    if (event.enabled === false) continue;
    const { startMs, endMs } = eventEngine.eventWindow(event);
    if (startMs == null || endMs == null) continue;

    // 開始公告：進入生效視窗即發（去重保證一次）
    if (now >= startMs && now < endMs) {
      if (await announceOnce(client, event, "start", startMs)) announced += 1;
    }
    // 結束公告：剛結束、且在寬限窗內才發（避免補發歷史活動）
    if (now >= endMs && now - endMs < graceMs) {
      if (await announceOnce(client, event, "end", endMs)) announced += 1;
    }
  }
  return { announced };
}

async function eventScheduler(client: Client) {
  if (!eventEngine.isSystemEnabled()) {
    logger.debug(`[EVENT] 限時活動系統未啟用，跳過排程`);
    return;
  }

  registerCron(client, {
    name: "event.announcer",
    label: "限時活動公告",
    schedule: eventEngine.cfg().scanCronSchedule || "* * * * *",
    timezone: eventEngine.timezone(),
    runner: () => scanOnce(client),
  });
}

export = Object.assign(eventScheduler, {
  scanOnce: scanOnce,
  sendAnnouncement: sendAnnouncement,
});
