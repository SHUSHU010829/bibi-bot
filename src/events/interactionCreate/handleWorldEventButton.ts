// 世界事件按鈕處理器
//
// customId（dispatch 用 _，欄位用 |，因為 eventDbId / itemId 本身含 _）：
//   we_view|<eventDbId>                       — 從公告點查看（不限 user）
//   we_donate|<viewerId>|<eventDbId>          — 開啟捐獻選單
//   we_fill|<viewerId>|<eventDbId>            — 花圃一次捐滿今天的上限
//   we_pick|<viewerId>|<eventDbId>            — Select 選物品
//   we_give|<viewerId>|<eventDbId>|<itemId>|<qty> — 確認捐獻

import { MessageFlags } from "discord.js";

import * as worldEventService from "../../features/worldEvent/worldEventService";
import { itemLabel } from "../../features/worldEvent/worldEventItems";
import * as worldEventView from "../../features/worldEvent/worldEventView";
import { guildWarehouse } from "../../config";
import { deferReplySafe, deferUpdateSafe } from "../../utils/safeAck";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";
import type { ContainerBuilder } from "discord.js";
import type { LooseResult } from "../../types/serviceResult";
import logger = require("../../utils/logger");

type DonateFail = LooseResult<
  Extract<Awaited<ReturnType<typeof worldEventService.donate>>, { ok: false }>
>;


// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
const splitId = (id: string) => id.split("|");

const editReplyV2 = (interaction: ButtonInteraction | StringSelectMenuInteraction, c: ContainerBuilder) =>
  interaction.editReply({
    components: [c],
    flags: MessageFlags.IsComponentsV2,
  });

const verifyViewer = (interaction: ButtonInteraction | StringSelectMenuInteraction, viewerId: string) => {
  if (interaction.user.id !== viewerId) {
    return interaction
      .reply({ content: "這不是你的面板。", flags: MessageFlags.Ephemeral })
      .catch(() => {});
  }
  return null;
};

async function loadEvent(client: Client, eventDbId: string) {
  return await client.worldEventsCollection
    .findOne({ event_db_id: eventDbId })
    .catch(() => null);
}

async function getPersonalQty(client: Client, userId: string, guildId: string, itemId: string) {
  // 逼幣存在 UserCoins，不在任何袋子裡
  if (itemId === worldEventService.CURRENCY_ITEM) {
    const c = await client.userCoinsCollection?.findOne({ userId, guildId }).catch(() => null);
    return c?.totalCoins || 0;
  }
  const meta = guildWarehouse?.items?.[itemId as keyof typeof guildWarehouse.items];
  const bag =
    meta?.kind === "fish_bag"
      ? "fish_bag"
      : meta?.kind === "veggie_bag"
      ? "veggie_bag"
      : "backpack";
  const p = await client.miningProfilesCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  // 三種袋子都是動態物品表（item key → 數量）
  const inventory = (p?.[bag] || {}) as Record<string, number>;
  return inventory[itemId] || 0;
}

async function getGuildQty(client: Client, userId: string, guildId: string, itemId: string) {
  if (itemId === worldEventService.CURRENCY_ITEM) return 0;
  const m = await client.guildClubMembersCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  if (!m) return 0;
  const r = await client.guildClubWarehouseCollection
    .findOne({ guild_club_id: m.guild_club_id, item_id: itemId })
    .catch(() => null);
  return r?.available_qty || 0;
}

async function handleView(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // we_view|<eventDbId>
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
  const eventDbId = splitId(interaction.customId)[1];
  const event = await loadEvent(client, eventDbId);
  if (!event) {
    return editReplyV2(
      interaction,
      worldEventView.buildSimpleError({
        title: "❌ 事件不存在",
        body: "可能已結束。",
      })
    );
  }
  return editReplyV2(
    interaction,
    worldEventView.buildHomePanel({
      viewerId: interaction.user.id,
      events: [event],
    })
  );
}

async function handleDonate(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // we_donate|<viewerId>|<eventDbId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const eventDbId = parts[2];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const event = await loadEvent(client, eventDbId);
  if (!event || event.state !== "collecting") {
    return editReplyV2(
      interaction,
      worldEventView.buildSimpleError({
        title: "❌ 事件已結束",
        body: "此事件不再接受捐獻。",
      })
    );
  }
  return editReplyV2(
    interaction,
    worldEventView.buildDonatePicker({ viewerId, event })
  );
}

async function handleFill(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // we_fill|<viewerId>|<eventDbId>
  const [, viewerId, eventDbId] = splitId(interaction.customId);
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const r = await worldEventService.fillDaily(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    eventDbId,
  });
  return editReplyV2(
    interaction,
    r
      ? worldEventView.buildFillResult(r)
      : worldEventView.buildSimpleError({
          title: "❌ 花圃已結束",
          body: "這次的花圃不再接受捐獻。",
          hint: "每週五晚上 8 點會再開",
        }),
  );
}

async function handlePick(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // we_pick|<viewerId>|<eventDbId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const eventDbId = parts[2];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const itemId = (interaction as StringSelectMenuInteraction).values?.[0];
  const event = await loadEvent(client, eventDbId);
  if (!event || !itemId || event.state !== "collecting") {
    return editReplyV2(
      interaction,
      worldEventView.buildSimpleError({
        title: "❌ 事件已結束",
        body: "此事件不再接受捐獻。",
      })
    );
  }
  const dailyLimit = (event.daily_limits || {})[itemId] || 0;
  const [maxPersonal, maxGuild, usedToday] = await Promise.all([
    getPersonalQty(client, interaction.user.id, interaction.guildId as string, itemId),
    getGuildQty(client, interaction.user.id, interaction.guildId as string, itemId),
    dailyLimit > 0
      ? worldEventService.donatedTodayBy(client, {
          eventDbId,
          userId: interaction.user.id,
          itemId,
        })
      : 0,
  ]);
  return editReplyV2(
    interaction,
    worldEventView.buildQtyPicker({
      viewerId,
      event,
      itemId,
      maxPersonal,
      maxGuild,
      dailyLimit,
      usedToday,
    })
  );
}

async function handleGive(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // we_give|<viewerId>|<eventDbId>|<itemId>|<qty>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const eventDbId = parts[2];
  const itemId = parts[3];
  const qty = parseInt(parts[4], 10);
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const r = await worldEventService.donate(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    eventDbId,
    itemId,
    qty,
  });
  if (!r.ok) {
    return editReplyV2(interaction, donateErrorView(r));
  }
  return editReplyV2(
    interaction,
    worldEventView.buildDonateSuccess({
      event: r.event,
      deposited: r.deposited,
      fromPersonal: r.fromPersonal,
      fromGuild: r.fromGuild,
      itemId,
      completed: r.completed,
      buffEndsAt: r.buffEndsAt,
    })
  );
}

function donateErrorView(r: DonateFail) {
  const reason = r.reason;
  if (reason === "event_not_found" || reason === "event_not_collecting" || reason === "event_expired")
    return worldEventView.buildSimpleError({
      title: "❌ 事件無法捐獻",
      body: "此事件已不在募集階段。",
    });
  if (reason === "no_more_needed")
    return worldEventView.buildSimpleError({
      title: "❌ 此物資已滿",
      body: "事件已達到此物資的徵集上限。",
    });
  if (reason === "insufficient_personal")
    return worldEventView.buildSimpleError({
      title: "❌ 個人背包不足",
      body: "你的數量不夠捐這麼多。",
    });
  if (reason === "insufficient_guild_warehouse")
    return worldEventView.buildSimpleError({
      title: "❌ 公會倉庫不足",
      body: "公會倉庫的此物資不夠這次捐獻量。",
    });
  if (reason === "guild_source_needs_membership")
    return worldEventView.buildSimpleError({
      title: "❌ 必須在公會中才能用公會倉庫",
      body: "個人背包不足以填滿此次捐獻，且你不在公會。",
    });
  if (reason === "no_pioneer_hammer")
    return worldEventView.buildSimpleError({
      title: "🔒 還沒有拓荒錘",
      body: "全服共建活動需要先打造 **🔨 拓荒錘** 才能投入資源。\n合成材料：鐵礦 ×50、煤炭 ×10（非消耗品，打一把用到底）",
      hint: "到 `/工坊` →「合成」→「活動」分頁打造",
    });
  if (reason === "daily_limit")
    return worldEventView.buildSimpleError({
      title: "⏳ 今天的投入額度已用完",
      body: `**${itemLabel(r.item_id)}** 每日上限 ${(r.limit || 0).toLocaleString()}，你今天已投入 ${(r.usedToday || 0).toLocaleString()}。`,
      hint: "每日上限是為了讓活動撐過多天，明天 00:00（台北）重置",
    });
  if (reason === "insufficient_coins")
    return worldEventView.buildSimpleError({
      title: "❌ 逼幣不足",
      body: `需要 ${(r.need || 0).toLocaleString()} 逼幣，你只有 ${(r.have || 0).toLocaleString()}。`,
      hint: "去 `/打工`、`/地下城` 或賣點礦石再回來",
    });
  return worldEventView.buildSimpleError({
    title: "❌ 捐獻失敗",
    body: "這次捐獻沒有成功，請再試一次。",
    hint: "若持續發生請呼叫舒舒",
  });
}

async function handleWorldEventButton(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  const id = interaction.customId || "";
  if (!id.startsWith("we_")) return;

  const prefix = id.split("|")[0];

  try {
    if (interaction.isStringSelectMenu?.()) {
      if (prefix === "we_pick") return handlePick(client, interaction);
    }
    if (!interaction.isButton()) return;
    if (prefix === "we_view") return handleView(client, interaction);
    if (prefix === "we_donate") return handleDonate(client, interaction);
    if (prefix === "we_fill") return handleFill(client, interaction);
    if (prefix === "we_give") return handleGive(client, interaction);
  } catch (e) {
    logger.error(`[WORLD_EVENT] ${id} 失敗：${errStack(e) || errMessage(e)}`);
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["we_"] as const;

export = Object.assign(handleWorldEventButton, { customIdPrefixes });
