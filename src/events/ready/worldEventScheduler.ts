import { registerCron } from "../../utils/cronRegistry";
import {
ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags
} from "discord.js";

import config = require("../../config");
import * as worldEventService from "../../features/worldEvent/worldEventService";
import type { WorldEventDefConfig } from "../../features/worldEvent/worldEventService";
import type { WorldEventDoc } from "../../types/db";
import * as worldEventBuffs from "../../features/worldEvent/worldEventBuffs";
import { formatWorldEventBuff } from "../../features/buff/buffLabels";
import { itemLabel } from "../../features/worldEvent/worldEventItems";
import { errCode } from "../../utils/errorInfo";
import type { Client, SendableChannels } from "discord.js";
import logger = require("../../utils/logger");

const eventDef = (id: string) => worldEventService.eventDef(id);
const { overallProgressPct } = worldEventService;

type WorldEvent = WorldEventDoc;

const COLOR_OPEN = 0xf1c40f;
const COLOR_BUFF = 0x2ecc71;
const COLOR_END = 0x95a5a6;
const COLOR_FAIL = 0xe74c3c;

function resolveChannelId() {
  return config?.worldEvents?.announceChannelId
    || config?.guildClub?.announce?.channelIdOverride
    // config 目前沒有頂層 announceChannelId（只有 worldEvents / guildClub 底下有），
    // 這條 fallback 取不到值，但留著以免之後真的加上頂層設定。
    || (config as Record<string, unknown>).announceChannelId as string
    || "";
}

function resolveRoleId() {
  return config?.worldEvents?.announceRoleId || "";
}

// 在 Components v2 訊息中加入 role mention：把 <@&ID> 放進 TextDisplay 並
// 在 send 時帶 allowedMentions.roles 才會真的 ping（否則只顯示文字不通知）。
function prependRoleMention(container: ContainerBuilder, roleId: string | null | undefined) {
  if (!roleId) return container;
  // 直接 mutate components 陣列：把第一個 TextDisplay 內容前面加上 ping
  const comps = container.components || [];
  for (const comp of comps) {
    // 就地改 builder 的 component：型別是所有 container 子元件的聯集，
    // 這裡只動確定是 TextDisplay 的那一個
    const node = comp as TextDisplayBuilder;
    if (node.data?.type === 10 /* TextDisplay */ || comp.constructor?.name === "TextDisplayBuilder") {
      const current = node.data?.content || "";
      node.setContent(`<@&${roleId}>\n${current}`);
      return container;
    }
  }
  return container;
}

async function claimAnnounce(client: Client, eventDbId: string, phase: string) {
  if (!client.worldEventAnnouncementsCollection) return false;
  try {
    await client.worldEventAnnouncementsCollection.insertOne({
      event_db_id: eventDbId,
      phase,
      created_at: new Date(),
    });
    return true;
  } catch (e) {
    if (errCode(e) === 11000) return false;
    return false;
  }
}

function buildOpenContainer(event: WorldEvent) {
  const c = new ContainerBuilder().setAccentColor(event.color || COLOR_OPEN);
  const def: Partial<WorldEventDefConfig> = eventDef(event.event_id) || {};
  const heading = { mainline: "主線活動開啟", garden: "本週花圃開種", buff: "世界事件開啟" }[event.kind];
  const daily = event.daily_limits || {};
  const reqLines = Object.entries(event.requirements_remaining || {})
    .map(([k, v]) => {
      const limit = daily[k];
      return (
        `• ${itemLabel(k)} 0 / ${(v || 0).toLocaleString()}`
        + (limit ? `　-# 每人每日上限 ${limit.toLocaleString()}` : "")
      );
    })
    .join("\n");
  c.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# ${event.emoji || "🌍"} ${heading}：${event.label}\n${worldEventService.descriptionOf(event)}`
    )
  );
  // 先講「達標後拿得到什麼」再講「要交什麼」——沒有這段，玩家只看得到成本。
  // 文案與達標公告共用 completion.lines，避免兩邊各寫一份而改到不一致。
  const unlockLines = def.completion?.lines || [];
  if (unlockLines.length) {
    c.addSeparatorComponents(new SeparatorBuilder());
    c.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        event.kind === "garden"
          ? `🎁 **種滿後的獎勵**\n${unlockLines.join("\n")}`
          : `🎁 **達標後全服永久解鎖**\n${unlockLines.join("\n")}\n` +
              `-# 這些是永久開放，不是限時 buff。`
      )
    );
  }
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**徵集需求：**\n${reqLines}\n\n` +
        `截止時間：<t:${Math.floor(new Date(event.ends_at).getTime() / 1000)}:R>`
    )
  );
  // 主線需要拓荒錘才捐得了，不在開場講的話玩家會直接撞到「還沒有拓荒錘」
  if (def.entryRequirement) {
    c.addSeparatorComponents(new SeparatorBuilder());
    c.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`🔨 **參加前置**\n${def.entryRequirement}`)
    );
  }
  c.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`we_view|${event.event_db_id}`)
        .setLabel(`查看事件 / 捐獻`)
        .setEmoji("🎁")
        .setStyle(ButtonStyle.Primary)
    )
  );
  return c;
}

function buildBuffStartContainer(event: WorldEvent) {
  const c = new ContainerBuilder().setAccentColor(COLOR_BUFF);
  // 主線活動給的是永久解鎖、不是會過期的 buff，rewards.buffs 是空的。
  // 沿用一般事件的「全服 buff 啟動 / 持續至 X」會印出空白區塊而且語意也錯。
  const completion = eventDef(event.event_id)?.completion;
  if (completion) {
    c.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ✅ ${event.emoji || "🌍"} ${event.label} 達標！\n## ${completion.title}`
      )
    );
    c.addSeparatorComponents(new SeparatorBuilder());
    c.addTextDisplayComponents(
      new TextDisplayBuilder().setContent((completion.lines || []).join("\n"))
    );
    if (completion.footer) {
      c.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# ${completion.footer}`)
      );
    }
    return c;
  }

  const buffLines = Object.entries((event.rewards?.buffs || {}) as Record<string, number>)
    .map(([k, v]) => `• ${formatWorldEventBuff(k, v)}`)
    .join("\n");
  c.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# ✅ ${event.emoji || "🌍"} ${event.label} 達標！全服 buff 啟動`
    )
  );
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**全伺服器 buff：**\n${buffLines}\n\n` +
        `持續至 <t:${Math.floor(new Date(event.ends_at).getTime() / 1000)}:R>`
    )
  );
  return c;
}

/** 花圃剩最後幾小時：直接講還差什麼 */
function buildGardenReminder(event: WorldEvent) {
  const missing = Object.entries(event.requirements_remaining)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `• ${itemLabel(k)} 還差 **${v.toLocaleString()}**`);
  return new ContainerBuilder()
    .setAccentColor(event.color || COLOR_OPEN)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${event.emoji} 花圃還差一點（${overallProgressPct(event)}%）\n${missing.join("\n")}\n\n<t:${Math.floor(event.ends_at.getTime() / 1000)}:R> 截止`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`we_view|${event.event_db_id}`)
          .setLabel("我來補")
          .setEmoji("🌷")
          .setStyle(ButtonStyle.Primary),
      ),
    );
}

function buildMilestoneContainer(event: WorldEvent, milestone: number) {
  const c = new ContainerBuilder().setAccentColor(event.color || COLOR_OPEN);
  const lines = Object.entries((event.requirements_total || {}) as Record<string, number>)
    .map(([k, total]) => {
      const remain = (event.requirements_remaining as Record<string, number> || {})[k] || 0;
      const filled = total - remain;
      const ratio = total ? Math.max(0, Math.min(1, filled / total)) : 1;
      const on = Math.round(ratio * 12);
      return `• ${itemLabel(k)}　${filled.toLocaleString()} / ${total.toLocaleString()}\n`
        + `\`${"█".repeat(on)}${"░".repeat(12 - on)} ${Math.floor(ratio * 100)}%\``;
    })
    .join("\n");
  c.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# ${event.emoji || "🌍"} ${event.label} 進度 ${milestone}%`,
    ),
  );
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines));
  c.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`we_view|${event.event_db_id}`)
        .setLabel("查看事件 / 捐獻")
        .setEmoji("🎁")
        .setStyle(ButtonStyle.Primary),
    ),
  );
  return c;
}

function buildEndContainer(event: WorldEvent, kind: string) {
  const c = new ContainerBuilder().setAccentColor(
    kind === "buff_ended" ? COLOR_END : COLOR_FAIL
  );
  const title =
    kind === "buff_ended"
      ? `# 🏁 ${event.label} buff 結束`
      : `# ⏰ ${event.label} 募集逾時`;
  const body =
    kind === "buff_ended"
      ? `全服 buff 已停止，感謝大家的貢獻。`
      : event.kind === "garden"
        ? `這週的花圃沒有種滿，種到 ${overallProgressPct(event)}%。${
            worldEventService.gardenXpShare({ ...event, state: "ended" }) > 0 ? "有幫忙的人還是拿得到一半經驗。" : ""
          }下週五晚上再試一次。`
        : `本次募集未達標，全服 buff 不會啟動。請等下次機會。`;
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(title));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  return c;
}

async function sendAnnounce(client: Client, channelId: string, container: ContainerBuilder, { ping = false } = {}) {
  if (!channelId) return;
  const ch = (await client.channels.fetch(channelId).catch(() => null)) as SendableChannels | null;
  if (!ch?.isTextBased?.()) return;
  const roleId = ping ? resolveRoleId() : "";
  if (roleId) prependRoleMention(container, roleId);
  await ch
    .send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: roleId ? { roles: [roleId] } : { parse: [] },
    })
    .catch((e) => logger.warn(`[WORLD_EVENT] 公告失敗：${e.message}`));
}

async function scanOnce(client: Client) {
  if (!worldEventService.isEnabled()) return;
  if (!client?.worldEventsCollection) return;
  const channelId = resolveChannelId();

  // 1) 收尾過期事件（結束類公告不 ping，避免擾民）
  const settled = await worldEventService.settleExpired(client).catch(() => ({ transitions: [] }));
  for (const t of settled.transitions || []) {
    const kind = t.from === "buffing" ? "buff_ended" : "collect_failed";
    if (await claimAnnounce(client, t.event.event_db_id, kind)) {
      await sendAnnounce(client, channelId, buildEndContainer(t.event, kind));
    }
  }

  await worldEventService
    .openGardenIfDue(client)
    .catch((e) => logger.warn(`[WORLD_EVENT] 花圃開啟失敗：${e.message}`));

  // 2) 廣播：新開的 collecting + 新進入的 buffing（這兩個值得 ping）
  const active = await worldEventService.getActiveEvents(client);
  for (const e of active) {
    if (e.state === "collecting") {
      if (await claimAnnounce(client, e.event_db_id, "open")) {
        // 每週固定的花圃不標記身分組，免得變成洗通知
        await sendAnnounce(client, channelId, buildOpenContainer(e), { ping: e.kind !== "garden" });
      }
    } else if (e.state === "buffing") {
      if (await claimAnnounce(client, e.event_db_id, "buff_started")) {
        await sendAnnounce(client, channelId, buildBuffStartContainer(e), { ping: true });
      }
    }
    if (
      e.kind === "garden" &&
      e.state === "collecting" &&
      e.ends_at.getTime() - Date.now() <= config.worldEvents.garden.remindHoursLeft * 3600 * 1000 &&
      (await claimAnnounce(client, e.event_db_id, "remind"))
    ) {
      await sendAnnounce(client, channelId, buildGardenReminder(e));
    }
    // 主線活動跑好幾天，中間要有進度回報維持參與感
    if (e.kind === "mainline" && e.state === "collecting") {
      const pct = overallProgressPct(e);
      for (const milestone of [75, 50, 25]) {
        if (pct < milestone) continue;
        if (await claimAnnounce(client, e.event_db_id, `pct${milestone}`)) {
          await sendAnnounce(client, channelId, buildMilestoneContainer(e, milestone), { ping: true });
        }
        break;
      }
    }
  }

  for (const e of await worldEventService.gardensToReward(client)) await worldEventService.rewardGarden(client, e);

  // 3) 主線達標公告：mainline 達標後 state 直接進 completed（沒有會過期的
  //    buffing 階段），所以不在 getActiveEvents 裡，得另外撈才發得出來。
  for (const e of await worldEventService.getRecentlyCompleted(client)) {
    if (e.kind === "garden") {
      if (await claimAnnounce(client, e.event_db_id, "completed")) {
        await sendAnnounce(client, channelId, buildBuffStartContainer(e));
      }
      continue;
    }
    if (await claimAnnounce(client, e.event_db_id, "completed")) {
      await sendAnnounce(client, channelId, buildBuffStartContainer(e), { ping: true });
    }
  }

  // 4) refresh buff cache（每分鐘）
  await worldEventBuffs.refreshCache(client).catch(() => {});
}

async function worldEventScheduler(client: Client) {
  if (!worldEventService.isEnabled()) {
    logger.debug(`[WORLD_EVENT] 系統未啟用，跳過排程`);
    return;
  }
  // 啟動時先 refresh 一次
  await worldEventBuffs.refreshCache(client).catch(() => {});
  registerCron(client, {
    name: "world_event.scan",
    label: "世界事件掃描",
    schedule: "* * * * *",
    timezone: "Asia/Taipei",
    runner: () => scanOnce(client),
  });
}

export = Object.assign(worldEventScheduler, {
  scanOnce: scanOnce,
});
