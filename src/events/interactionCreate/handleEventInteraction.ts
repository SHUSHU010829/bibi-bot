import "colors";
import { MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

import {
  createEvent,
  takeCreateDraft,
  buildNoticeContainer,
  toggleJoin,
  cancelEvent,
  settleEvent,
  setRecruitmentClosed,
  refreshEventMessage,
  buildManagePanel,
  buildPickSelect,
  buildAmountModal
} from "../../features/event/hostedEvent";
import * as fundraiseSplit from "../../features/event/fundraiseSplit";
import * as fundraiseView from "../../features/event/fundraiseView";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe, deferUpdateSafe, isUnknownInteraction } from "../../utils/safeAck";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, Guild, GuildMember, ModalSubmitInteraction, StringSelectMenuInteraction } from "discord.js";
import type { WithId } from "mongodb";
import type { HostedEventDoc } from "../../types/db/hostedEvent";


// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
// 結算選名次的暫存：key=`${eventId}:${hostId}` → { picks: [userId,...] }
const pendingPicks = new Map<string, { picks: string[]; ts: number }>();
const PICK_TTL_MS = 10 * 60 * 1000;

function setPicks(eventId: string, hostId: string, picks: string[]) {
  pendingPicks.set(`${eventId}:${hostId}`, { picks, ts: Date.now() });
}

function getEntry(eventId: string, hostId: string) {
  const key = `${eventId}:${hostId}`;
  const entry = pendingPicks.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > PICK_TTL_MS) {
    pendingPicks.delete(key);
    return null;
  }
  return entry;
}

function getPicks(eventId: string, hostId: string) {
  return getEntry(eventId, hostId)?.picks || [];
}

function clearPicks(eventId: string, hostId: string) {
  pendingPicks.delete(`${eventId}:${hostId}`);
}

function isEventInteraction(customId: string) {
  return (
    typeof customId === "string" &&
    (customId.startsWith("eventcreate_confirm_") ||
      customId.startsWith("eventcreate_cancel_") ||
      customId.startsWith("event_join_") ||
      customId.startsWith("event_manage_") ||
      customId.startsWith("event_settle_") ||
      customId.startsWith("event_cancel_") ||
      customId.startsWith("event_toggleopen_") ||
      customId.startsWith("event_pick_") ||
      customId.startsWith("event_fundconfirm_") ||
      customId.startsWith("event_amounts_"))
  );
}

async function loadEventByCustomId(client: Client, customId: string, prefix: string) {
  const eventId = customId.slice(prefix.length);
  const doc = await client.hostedEventsCollection.findOne({ eventId });
  return { eventId, doc };
}

async function fetchParticipantMembers(guild: Guild | null, ids: string[]) {
  const map = new Map<string, GuildMember>();
  if (!guild) return map;
  await Promise.all(
    ids.map(async (id: string) => {
      const m = await guild.members.fetch(id).catch(() => null);
      if (m) map.set(id, m);
    })
  );
  return map;
}

async function handleCreateConfirm(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferUpdateSafe(interaction))) return;

  const rest = interaction.customId.slice("eventcreate_confirm_".length);
  const sep = rest.indexOf("_");
  const hostId = rest.slice(0, sep);
  const token = rest.slice(sep + 1);

  if (interaction.user.id !== hostId) {
    return interaction.editReply({
      components: [buildNoticeContainer("❌ 這不是你的活動建立確認。", "cancel")],
      flags: MessageFlags.IsComponentsV2,
    });
  }

  const entry = takeCreateDraft(token);
  if (!entry || entry.hostId !== hostId) {
    return interaction.editReply({
      components: [
        buildNoticeContainer("⌛ 確認已逾時或失效（5 分鐘），未扣款。請重新使用 /活動。", "warn"),
      ],
      flags: MessageFlags.IsComponentsV2,
    });
  }

  try {
    const { eventDoc, message } = await createEvent(client, {
      // 這些按鈕只在公會頻道出現（/活動 本身限公會），guild 必定有
      guild: interaction.guild as Guild,
      host: interaction.user,
      member: interaction.member,
      ...entry.draft,
    });
    await interaction.editReply({
      components: [
        buildNoticeContainer(
          `✅ 活動已建立！已扣除並鎖定 **${entry.draft.prizePool.toLocaleString()}** credits。\n` +
            `📢 活動訊息：${message.url}\n活動 ID：\`${eventDoc.eventId}\``,
        ),
      ],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.log(`[ERROR] event create confirm: ${err}\n${errStack(err) || ""}`.red);
    await interaction
      .editReply({
        components: [buildNoticeContainer(`❌ ${errMessage(err) || err}`, "cancel")],
        flags: MessageFlags.IsComponentsV2,
      })
      .catch(() => {});
  }
}

async function handleCreateCancel(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferUpdateSafe(interaction))) return;

  const rest = interaction.customId.slice("eventcreate_cancel_".length);
  const sep = rest.indexOf("_");
  const hostId = rest.slice(0, sep);
  const token = rest.slice(sep + 1);

  if (interaction.user.id !== hostId) {
    return interaction.editReply({
      components: [buildNoticeContainer("❌ 這不是你的操作。", "cancel")],
      flags: MessageFlags.IsComponentsV2,
    });
  }

  takeCreateDraft(token);
  await interaction.editReply({
    components: [buildNoticeContainer("✖️ 已取消，未扣款。", "cancel")],
    flags: MessageFlags.IsComponentsV2,
  });
}

async function handleJoinButton(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

  const { doc } = await loadEventByCustomId(client, interaction.customId, "event_join_");
  if (!doc) {
    return interaction.editReply("❌ 找不到活動。");
  }
  if (doc.status !== "RECRUITING") {
    return interaction.editReply("❌ 活動已不在報名階段。");
  }
  if (interaction.user.id === doc.hostId) {
    return interaction.editReply("❌ 主辦人不能報名自己的活動。");
  }

  const result = await toggleJoin(client, doc, interaction.user.id);

  if (result.action === "full") {
    return interaction.editReply("🚫 活動人數已滿，無法報名。");
  }
  if (result.action === "closed") {
    return interaction.editReply("🔒 報名已截止，無法加入。");
  }

  await refreshEventMessage(client, result.doc).catch(() => {});

  if (result.action === "join") {
    return interaction.editReply(`✅ 已報名活動「${doc.name}」。`);
  }
  return interaction.editReply(`↩️ 已取消報名活動「${doc.name}」。`);
}

async function handleManageButton(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

  const { doc } = await loadEventByCustomId(client, interaction.customId, "event_manage_");
  if (!doc) {
    return interaction.editReply({ content: "❌ 找不到活動。" });
  }
  if (interaction.user.id !== doc.hostId) {
    return interaction.editReply({
      content: "❌ 只有主辦人可以管理這個活動。",
    });
  }
  if (doc.status !== "RECRUITING") {
    return interaction.editReply({
      content: `❌ 活動已經 ${doc.status === "SETTLED" ? "結算" : "取消"}。`,
    });
  }

  await interaction.editReply({
    content:
      `⚙️ 活動「${doc.name}」管理面板\n` +
      `目前報名 **${doc.participants.length}** 人（需 ≥ ${doc.minParticipants} 人才能結算）`,
    components: [buildManagePanel(doc)],
  });
}

async function handleToggleOpenButton(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferUpdateSafe(interaction))) return;

  const { doc } = await loadEventByCustomId(
    client,
    interaction.customId,
    "event_toggleopen_"
  );
  if (!doc) return interaction.editReply({ content: "❌ 找不到活動。", components: [] });
  if (interaction.user.id !== doc.hostId) {
    return interaction.editReply({ content: "❌ 只有主辦人能操作。", components: [] });
  }
  if (doc.status !== "RECRUITING") {
    return interaction.editReply({
      content: "❌ 活動已不在報名階段。",
      components: [],
    });
  }

  try {
    const next = !doc.recruitmentClosed;
    const updated = await setRecruitmentClosed(client, doc, next);
    await interaction.editReply({
      content: next
        ? `🔒 已結束「${doc.name}」的報名，原訊息「參與」鈕已禁用。`
        : `🔓 已重新開放「${doc.name}」的報名。`,
      components: [buildManagePanel(updated)],
    });
  } catch (err) {
    console.log(`[ERROR] event toggle recruitment: ${err}`.red);
    await interaction.editReply({ content: `❌ ${errMessage(err) || err}`, components: [] });
  }
}

async function handleCancelButton(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferUpdateSafe(interaction))) return;

  const { doc } = await loadEventByCustomId(client, interaction.customId, "event_cancel_");
  if (!doc) return interaction.editReply({ content: "❌ 找不到活動。", components: [] });
  if (interaction.user.id !== doc.hostId) {
    return interaction.editReply({ content: "❌ 只有主辦人能取消活動。", components: [] });
  }
  if (doc.status !== "RECRUITING") {
    return interaction.editReply({
      content: "❌ 活動已不在報名階段，無法取消。",
      components: [],
    });
  }

  try {
    const cancelled = await cancelEvent(client, doc, interaction.user);
    clearPicks(doc.eventId, doc.hostId);
    const fee = cancelled.refundFee || 0;
    const net = cancelled.refundNet ?? cancelled.prizePool;
    const feeLine =
      fee > 0
        ? `（系統抽成 ${fee.toLocaleString()} credits，實退 ${net.toLocaleString()}）`
        : "";
    await interaction.editReply({
      content: `🚫 活動「${cancelled.name}」已取消，獎金 ${net.toLocaleString()} credits 已退還。${feeLine}`,
      components: [],
    });
  } catch (err) {
    console.log(`[ERROR] event cancel: ${err}`.red);
    await interaction.editReply({ content: `❌ ${errMessage(err) || err}`, components: [] });
  }
}

async function startSettleFlow(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

  const { doc } = await loadEventByCustomId(client, interaction.customId, "event_settle_");
  if (!doc) {
    return interaction.editReply({ content: "❌ 找不到活動。" });
  }
  if (interaction.user.id !== doc.hostId) {
    return interaction.editReply({ content: "❌ 只有主辦人能結算。" });
  }
  if (doc.status !== "RECRUITING") {
    return interaction.editReply({
      content: "❌ 活動已不在報名階段。",
    });
  }
  if (doc.participants.length < doc.minParticipants) {
    return interaction.editReply({
      content: `❌ 報名人數 ${doc.participants.length} 人未達最少 ${doc.minParticipants} 人。`,
    });
  }

  const effectiveRanks = Math.min(doc.rankCount, doc.participants.length);

  clearPicks(doc.eventId, doc.hostId);
  setPicks(doc.eventId, doc.hostId, []);

  const members = await fetchParticipantMembers(interaction.guild, doc.participants);

  const noteShort =
    effectiveRanks < doc.rankCount
      ? `（人數 ${doc.participants.length} < 名次 ${doc.rankCount}，將只發出 ${effectiveRanks} 名，` +
        `${doc.funding ? `獎池改照 ${effectiveRanks} 名的比例全數發完` : "剩餘退回主辦人"}）\n`
      : "";

  const splitNote = doc.funding
    ? `獎金與物品照固定比例分配：${fundraiseSplit.percentLabel(effectiveRanks)}\n`
    : "";

  await interaction.editReply({
    content: `🏆 開始結算「${doc.name}」（共 ${effectiveRanks} 名）\n${noteShort}${splitNote}請依序選出第 1 名。`,
    components: [buildPickSelect(doc, 1, [], members)],
  });
}

async function handlePickSelect(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferUpdateSafe(interaction))) return;

  // customId: event_pick_{eventId}_{rank}
  const rest = interaction.customId.slice("event_pick_".length);
  const lastUnderscore = rest.lastIndexOf("_");
  const eventId = rest.slice(0, lastUnderscore);
  const rank = parseInt(rest.slice(lastUnderscore + 1), 10);

  const doc = await client.hostedEventsCollection.findOne({ eventId });
  if (!doc) {
    return interaction.editReply({ content: "❌ 找不到活動。", components: [] });
  }
  if (interaction.user.id !== doc.hostId) {
    return interaction.editReply({ content: "❌ 只有主辦人能操作。", components: [] });
  }
  if (doc.status !== "RECRUITING") {
    clearPicks(eventId, doc.hostId);
    return interaction.editReply({ content: "❌ 活動已結束。", components: [] });
  }

  const picked = (interaction as StringSelectMenuInteraction).values[0];
  const currentPicks = getPicks(eventId, doc.hostId);

  if (currentPicks.length !== rank - 1) {
    clearPicks(eventId, doc.hostId);
    return interaction.editReply({
      content: "❌ 結算狀態已失效，請重新點「管理 → 結算」。",
      components: [],
    });
  }

  if (currentPicks.includes(picked)) {
    return interaction.editReply({
      content: `❌ 此成員已在名次內。請重選第 ${rank} 名。`,
      components: interaction.message?.components,
    });
  }

  const nextPicks = [...currentPicks, picked];
  setPicks(eventId, doc.hostId, nextPicks);

  const effectiveRanks = Math.min(doc.rankCount, doc.participants.length);
  const members = await fetchParticipantMembers(interaction.guild, doc.participants);
  const pickedLines = nextPicks
    .map((id, idx) => {
      const m = members.get(id);
      const name = m?.displayName || m?.user?.username || id;
      return `第 ${idx + 1} 名：${name}`;
    })
    .join("\n");

  if (rank < effectiveRanks) {
    return interaction.editReply({
      content: `✅ 已選\n${pickedLines}\n\n請選第 ${rank + 1} 名。`,
      components: [buildPickSelect(doc, rank + 1, nextPicks, members)],
    });
  }

  // 募資活動的分法是固定的，選完名次就直接預覽 → 送出，不用再填金額或指定物品。
  if (doc.funding) {
    return interaction.editReply({
      content:
        `✅ 名次選擇完成，以下是照固定比例算出的獎勵：\n\n` +
        `${fundraiseView.settlePreviewText(doc, nextPicks, members)}\n\n` +
        `募資獎金池 **${doc.prizePool.toLocaleString()}** credits 會全數發完。`,
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`event_fundconfirm_${eventId}`)
            .setLabel("送出結算")
            .setEmoji("🏆")
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(`event_settle_${eventId}`)
            .setLabel("重新選擇")
            .setStyle(ButtonStyle.Secondary),
        ),
      ],
    });
  }

  return interaction.editReply({
    content:
      `✅ 名次選擇完成\n${pickedLines}\n\n` +
      `獎金池：**${doc.prizePool.toLocaleString()}** credits\n` +
      `按「輸入各名次獎金」開啟視窗填入金額。`,
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`event_amounts_${eventId}`)
          .setLabel("輸入各名次獎金")
          .setEmoji("💰")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`event_settle_${eventId}`)
          .setLabel("重新選擇")
          .setStyle(ButtonStyle.Secondary),
      ),
    ],
  });
}

async function handleAmountsButton(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  const eventId = interaction.customId.slice("event_amounts_".length);
  const doc = await client.hostedEventsCollection.findOne({ eventId });
  if (!doc) {
    return interaction.reply({ content: "❌ 找不到活動。", flags: MessageFlags.Ephemeral });
  }
  if (doc.funding) {
    return interaction.reply({
      content: "❌ 募資活動的獎金是照固定比例分配的，請從「管理 → 結算」重新選一次名次。",
      flags: MessageFlags.Ephemeral,
    });
  }
  if (interaction.user.id !== doc.hostId) {
    return interaction.reply({ content: "❌ 只有主辦人能操作。", flags: MessageFlags.Ephemeral });
  }
  if (doc.status !== "RECRUITING") {
    clearPicks(eventId, doc.hostId);
    return interaction.reply({ content: "❌ 活動已結束。", flags: MessageFlags.Ephemeral });
  }

  const effectiveRanks = Math.min(doc.rankCount, doc.participants.length);
  const picks = getPicks(eventId, doc.hostId);
  if (picks.length !== effectiveRanks) {
    return interaction.reply({
      content: "❌ 名次選擇已失效，請從「管理 → 結算」重新開始。",
      flags: MessageFlags.Ephemeral,
    });
  }

  const members = await fetchParticipantMembers(interaction.guild, picks);
  const modal = buildAmountModal(doc, picks, members);
  await (interaction as ButtonInteraction).showModal(modal);
}

async function handleAmountsModal(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

  const eventId = interaction.customId.slice("event_amounts_".length);
  const doc = await client.hostedEventsCollection.findOne({ eventId });
  if (!doc) return interaction.editReply("❌ 找不到活動。");
  if (interaction.user.id !== doc.hostId) {
    return interaction.editReply("❌ 只有主辦人能操作。");
  }
  if (doc.status !== "RECRUITING") {
    clearPicks(eventId, doc.hostId);
    return interaction.editReply("❌ 活動已結束。");
  }

  const effectiveRanks = Math.min(doc.rankCount, doc.participants.length);
  const picks = getPicks(eventId, doc.hostId);
  if (picks.length !== effectiveRanks) {
    return interaction.editReply("❌ 名次選擇已失效，請重新結算。");
  }

  const prizes: number[] = [];
  for (let i = 1; i <= effectiveRanks; i += 1) {
    const raw = (interaction as ModalSubmitInteraction).fields.getTextInputValue(`prize_${i}`).trim().replace(/[,，\s]/g, "");
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 1) {
      return interaction.editReply(`❌ 第 ${i} 名的獎金「${raw}」不是有效的整數（需 ≥ 1）。`);
    }
    prizes.push(num);
  }

  return finishSettle(client, interaction, doc, picks, prizes);
}

async function finishSettle(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction, doc: WithId<HostedEventDoc>, picks: string[], prizes: number[] | null) {
  const eventId = doc.eventId;
  try {
    const winnerMembers = await fetchParticipantMembers(interaction.guild, picks);
    const settled = await settleEvent(client, doc, picks, prizes, winnerMembers);
    clearPicks(eventId, doc.hostId);
    const total = settled.totalPaid || 0;
    const prizeFeeTotal = settled.prizeFeeTotal || 0;
    const paidNet = total - prizeFeeTotal;
    const unpaid = doc.prizePool - total;
    const fee = settled.refundFee || 0;
    const net = settled.refundNet ?? unpaid;
    let tail = "。";
    if (unpaid > 0) {
      tail =
        fee > 0
          ? `，剩餘 ${unpaid.toLocaleString()}（系統抽成 ${fee.toLocaleString()}，退回給你 ${net.toLocaleString()}）。`
          : `，剩餘 ${net.toLocaleString()} 退回給你。`;
    }
    const feeLine = prizeFeeTotal > 0 ? `\n-# 獎金防洗錢抽成共 ${prizeFeeTotal.toLocaleString()} credits（參賽達門檻可免收）` : "";
    const retention = doc.funding?.retentionAmount || 0;
    const retentionLine =
      retention > 0 ? `\n-# 你保留的 ${retention.toLocaleString()} credits 已入帳。` : "";
    await interaction.editReply({
      content:
        `🎉 結算完成！得獎者實得 **${paidNet.toLocaleString()}** credits` +
        tail +
        feeLine +
        retentionLine +
        `\n活動訊息：<#${settled.channelId}>`,
      components: [],
    });
  } catch (err) {
    console.log(`[ERROR] event settle: ${err}\n${errStack(err) || ""}`.red);
    await interaction
      .editReply({ content: `❌ ${errMessage(err) || err}`, components: [] })
      .catch(() => {});
  }
}

// 募資活動的送出結算：獎金與物品都由 settleEvent 照固定比例算，這裡只確認名次還在。
async function handleFundSettleConfirm(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferUpdateSafe(interaction))) return;

  const eventId = interaction.customId.slice("event_fundconfirm_".length);
  const doc = await client.hostedEventsCollection.findOne({ eventId });
  if (!doc) return interaction.editReply({ content: "❌ 找不到活動。", components: [] });
  if (interaction.user.id !== doc.hostId) {
    return interaction.editReply({ content: "❌ 只有主辦人能操作。", components: [] });
  }
  if (doc.status !== "RECRUITING") {
    clearPicks(eventId, doc.hostId);
    return interaction.editReply({ content: "❌ 活動已結束。", components: [] });
  }

  const effectiveRanks = Math.min(doc.rankCount, doc.participants.length);
  const picks = getPicks(eventId, doc.hostId);
  if (picks.length !== effectiveRanks) {
    clearPicks(eventId, doc.hostId);
    return interaction.editReply({
      content: "❌ 結算狀態已失效，請重新點「管理 → 結算」。",
      components: [],
    });
  }

  return finishSettle(client, interaction, doc, picks, null);
}

async function handleEventInteraction(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  const customId = interaction.customId;
  if (!customId || !isEventInteraction(customId)) return;
  if (!client.hostedEventsCollection) return;

  // 速率限制
  const rl = consume(interaction.user.id, "btn:event", { windowMs: 1500, max: 1 });
  if (!rl.allowed) {
    const reply = {
      content: `⏳ 操作太頻繁，請 ${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
      flags: MessageFlags.Ephemeral as const,
    };
    try {
      if (interaction.isModalSubmit()) {
        await interaction.reply(reply);
      } else if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(reply);
      }
    } catch (_) { /* noop */ }
    return;
  }

  try {
    if (interaction.isButton()) {
      if (customId.startsWith("eventcreate_confirm_")) return await handleCreateConfirm(client, interaction);
      if (customId.startsWith("eventcreate_cancel_")) return await handleCreateCancel(client, interaction);
      if (customId.startsWith("event_join_")) return await handleJoinButton(client, interaction);
      if (customId.startsWith("event_manage_")) return await handleManageButton(client, interaction);
      if (customId.startsWith("event_settle_")) return await startSettleFlow(client, interaction);
      if (customId.startsWith("event_cancel_")) return await handleCancelButton(client, interaction);
      if (customId.startsWith("event_toggleopen_")) return await handleToggleOpenButton(client, interaction);
      if (customId.startsWith("event_amounts_")) return await handleAmountsButton(client, interaction);
      if (customId.startsWith("event_fundconfirm_")) return await handleFundSettleConfirm(client, interaction);
    } else if (interaction.isStringSelectMenu()) {
      if (customId.startsWith("event_pick_")) return await handlePickSelect(client, interaction);
    } else if (interaction.isModalSubmit()) {
      if (customId.startsWith("event_amounts_")) return await handleAmountsModal(client, interaction);
    }
  } catch (error) {
    console.log(`[ERROR] handleEventInteraction (${customId}): ${error}\n${errStack(error) || ""}`.red);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: "❌ 處理活動互動時發生錯誤。" });
      } else {
        await interaction.reply({
          content: "❌ 處理活動互動時發生錯誤。",
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (_) { /* noop */ }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  "eventcreate_confirm_", "eventcreate_cancel_", "event_join_", "event_manage_",
  "event_settle_", "event_cancel_", "event_toggleopen_", "event_pick_", "event_fundconfirm_",
  "event_amounts_",
] as const;

export = Object.assign(handleEventInteraction, { customIdPrefixes });
