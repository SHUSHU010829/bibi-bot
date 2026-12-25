import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from "discord.js";

import type {
  Client,
  Guild,
  GuildMember,
  GuildTextBasedChannel,
  SendableChannels,
  User,
} from "discord.js";
import type { Filter, WithId } from "mongodb";
import type { HostedEventDoc, HostedEventStatus } from "../../types/db";
import { displayNameOf } from "../../utils/memberRoles";
import type { MemberLike } from "../../utils/memberRoles";
import crypto from "crypto";
import grantCoins from "../economy/grantCoins";
import {
  computeRefundFee,
  computePrizeFee,
  getRefundFeeRate,
  getPrizeFeeRate,
  getPrizeFeeExemptParticipants,
} from "../economy/refundFee";
import { checkServerTenure } from "../economy/eligibility";
import { fireEventPayoutCheck } from "../economy/suspiciousTransferDetector";
import { hostedEvents as hostedEventsConfig } from "../../config";
import { plainifyUserMentions } from "../../utils/plainifyUserMentions";
import * as itemRegistry from "../economy/itemRegistry";
import * as fundraise from "./fundraiseService";
import * as fundraiseSplit from "./fundraiseSplit";
import * as fundraiseView from "./fundraiseView";
import type { FundraiseDoc } from "./fundraiseTypes";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

export const MAX_RANK_COUNT = hostedEventsConfig?.maxRankCount || 5;
type GuildLike = Guild | null | undefined;

export interface CreateEventOpts {
  guild: Guild;
  host: User;
  member?: MemberLike;
  name: string;
  description?: string | null;
  prizePool: number;
  rankCount: number;
  minParticipants: number;
  maxParticipants?: number | null;
}

/** 建立活動的待確認草稿（扣款前暫存在記憶體）。 */
export interface EventDraft {
  name: string;
  description: string | null;
  prizePool: number;
  rankCount: number;
  minParticipants: number;
  maxParticipants: number | null;
}

const EMBED_COLOR_ACTIVE = 0x57f287;
const EMBED_COLOR_SETTLED = 0xfee75c;
const EMBED_COLOR_CANCELLED = 0xed4245;

function newEventId(hostId: string) {
  return `evt-${Date.now().toString(36)}-${hostId.slice(-5)}`;
}

export function buildActiveContainer(eventDoc: HostedEventDoc, guild: GuildLike) {
  const {
    name,
    description,
    hostId,
    prizePool,
    rankCount,
    minParticipants,
    maxParticipants,
    participants,
    recruitmentClosed,
  } = eventDoc;

  const nameOf = (id: string) => plainifyUserMentions(guild, `<@${id}>`);

  const participantLine = participants.length
    ? participants.map((id) => nameOf(id)).join("、")
    : "（尚無人報名）";

  const capacityLabel = maxParticipants
    ? `${participants.length} / ${maxParticipants}（最少 ${minParticipants}）`
    : `${participants.length}（最少 ${minParticipants}）`;

  const isFull = maxParticipants && participants.length >= maxParticipants;
  let statusLabel;
  if (recruitmentClosed) statusLabel = "報名已截止";
  else if (isFull) statusLabel = "報名中（已滿）";
  else statusLabel = "報名中";

  const createdEpoch = Math.floor(
    (eventDoc.createdAt ? new Date(eventDoc.createdAt).getTime() : Date.now()) /
      1000,
  );

  const itemLine = fundraiseView.formatItemPool(eventDoc.funding?.itemPool);
  const poolLabel = eventDoc.funding ? "募資獎金池" : "獎金池";

  const container = new ContainerBuilder()
    .setAccentColor(recruitmentClosed ? 0x95a5a6 : EMBED_COLOR_ACTIVE)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🎉 ${name}\n${description || "（沒有描述）"}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**主辦人**：${nameOf(hostId)}\n` +
          `**${poolLabel}**：${prizePool.toLocaleString()} credits\n` +
          (itemLine ? `**物品獎池**：${itemLine.slice(0, 800)}\n` : "") +
          (eventDoc.funding
            ? `${fundraiseView.rankSplitLine(rankCount)}\n`
            : `**名次**：${rankCount} 名\n`) +
          `**報名人數**：${capacityLabel}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**${statusLabel}**\n${participantLine.slice(0, 3500)}`,
      ),
    );

  if (eventDoc.funding) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 由 ${eventDoc.funding.donorCount || 0} 位贊助者募得，主辦人保留 ${eventDoc.funding.hostRetentionPct || 0}%，` +
          "其餘連同物品獎池照名次比例全數發出。",
      ),
    );
  }

  return container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# 活動 ID：${eventDoc.eventId} ・ <t:${createdEpoch}:f>`,
    ),
  );
}

export function buildSettledContainer(eventDoc: HostedEventDoc, guild: GuildLike) {
  const {
    name,
    description,
    hostId,
    prizePool,
    winners = [],
    totalPaid = 0,
  } = eventDoc;
  const unpaid = prizePool - totalPaid;
  const medals = ["🥇", "🥈", "🥉", "🏅", "🏅"];

  const nameOf = (id: string) => plainifyUserMentions(guild, `<@${id}>`);

  const winnerLines = winners
    .sort((a, b) => a.rank - b.rank)
    .map((w) => {
      const received = w.prizeNet !== undefined ? w.prizeNet : w.prize;
      const feeNote =
        w.prizeFee > 0 ? `（已扣防洗錢 ${w.prizeFee.toLocaleString()}）` : "";
      const itemNote = fundraiseView.formatItemPool(w.items);
      return (
        `${medals[w.rank - 1] || "🏅"} 第 ${w.rank} 名 ${nameOf(w.userId)} — ${received.toLocaleString()} credits${feeNote}` +
        (itemNote ? `\n　└ 🎁 ${itemNote}` : "")
      );
    })
    .join("\n");

  const refundFee = eventDoc.refundFee || 0;
  const refundNet =
    eventDoc.refundNet !== undefined
      ? eventDoc.refundNet
      : Math.max(unpaid - refundFee, 0);

  const settledEpoch = Math.floor(
    (eventDoc.settledAt ? new Date(eventDoc.settledAt).getTime() : Date.now()) /
      1000,
  );

  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLOR_SETTLED)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🏆 ${name}（已結算）\n${description || "（沒有描述）"}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**主辦人**：${nameOf(hostId)}\n**${eventDoc.funding ? "募資獎金池" : "原始獎金池"}**：${prizePool.toLocaleString()} credits`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**得獎名單**\n${winnerLines || "（無）"}`,
      ),
    );

  if (eventDoc.funding) {
    const retention = eventDoc.funding.retentionAmount || 0;
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 由 ${eventDoc.funding.donorCount || 0} 位贊助者募得 ${(eventDoc.funding.raised || 0).toLocaleString()} credits，` +
          `主辦人保留 ${retention.toLocaleString()}（${eventDoc.funding.hostRetentionPct || 0}%），其餘已全數發出。`,
      ),
    );
  }

  if (unpaid > 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**未發出退回主辦人**：${refundNet.toLocaleString()} credits` +
          (refundFee > 0
            ? `\n**系統抽成（防洗錢）**：${refundFee.toLocaleString()} credits`
            : ""),
      ),
    );
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# 活動 ID：${eventDoc.eventId} ・ <t:${settledEpoch}:f>`,
    ),
  );

  return container;
}

export function buildCancelledContainer(eventDoc: HostedEventDoc, guild: GuildLike) {
  const refundFee = eventDoc.refundFee || 0;
  const refundNet =
    eventDoc.refundNet !== undefined
      ? eventDoc.refundNet
      : Math.max(eventDoc.prizePool - refundFee, 0);

  const lines = [
    `**主辦人**：${plainifyUserMentions(guild, `<@${eventDoc.hostId}>`)}`,
  ];
  if (eventDoc.funding) {
    const r = eventDoc.fundRefund;
    lines.push(
      `**已退還贊助者**：${(r?.refundedCoins || 0).toLocaleString()} credits（${r?.donorCount || 0} 位）`,
    );
    const itemLine = fundraiseView.formatItemPool(eventDoc.funding.itemPool);
    if (itemLine) lines.push(`**物品已退還**：${itemLine.slice(0, 800)}`);
    lines.push("-# 募資款項原路退回，主辦人未取得任何分潤。");
  } else {
    lines.push(`**獎金已退還**：${refundNet.toLocaleString()} credits`);
    if (refundFee > 0) {
      lines.push(
        `**系統抽成（防洗錢）**：${refundFee.toLocaleString()} credits`,
      );
    }
  }

  const cancelledEpoch = Math.floor(
    (eventDoc.cancelledAt
      ? new Date(eventDoc.cancelledAt).getTime()
      : Date.now()) / 1000,
  );

  return new ContainerBuilder()
    .setAccentColor(EMBED_COLOR_CANCELLED)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🚫 ${eventDoc.name}（已取消）\n${eventDoc.description || "（沒有描述）"}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join("\n")),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 活動 ID：${eventDoc.eventId} ・ <t:${cancelledEpoch}:f>`,
      ),
    );
}

export function buildActionRow(
  eventId: string,
  opts: { recruitmentClosed?: boolean } = {},
) {
  const { recruitmentClosed = false } = opts;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`event_join_${eventId}`)
      .setLabel(recruitmentClosed ? "報名已截止" : "參與")
      .setEmoji("🎟️")
      .setStyle(recruitmentClosed ? ButtonStyle.Secondary : ButtonStyle.Success)
      .setDisabled(recruitmentClosed),
    new ButtonBuilder()
      .setCustomId(`event_manage_${eventId}`)
      .setLabel("管理（限主辦人）")
      .setEmoji("⚙️")
      .setStyle(ButtonStyle.Secondary),
  );
}

export function buildManagePanel(eventDoc: HostedEventDoc) {
  const participantCount = eventDoc.participants.length;
  const canSettle =
    participantCount >= eventDoc.minParticipants && participantCount >= 1;
  const isClosed = !!eventDoc.recruitmentClosed;
  const effectiveRanks = Math.min(eventDoc.rankCount, participantCount);

  const settleBtn = new ButtonBuilder()
    .setCustomId(`event_settle_${eventDoc.eventId}`)
    .setLabel(
      canSettle
        ? effectiveRanks < eventDoc.rankCount
          ? `結算（${effectiveRanks} 名）`
          : "結算名次"
        : `結算（需 ≥ ${Math.max(eventDoc.minParticipants, 1)} 人）`,
    )
    .setEmoji("🏆")
    .setStyle(ButtonStyle.Primary)
    .setDisabled(!canSettle);

  const toggleBtn = new ButtonBuilder()
    .setCustomId(`event_toggleopen_${eventDoc.eventId}`)
    .setLabel(isClosed ? "重新開放報名" : "結束報名")
    .setEmoji(isClosed ? "🔓" : "🔒")
    .setStyle(isClosed ? ButtonStyle.Success : ButtonStyle.Secondary);

  const cancelBtn = new ButtonBuilder()
    .setCustomId(`event_cancel_${eventDoc.eventId}`)
    .setLabel("取消活動")
    .setEmoji("🚫")
    .setStyle(ButtonStyle.Danger);

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    settleBtn,
    toggleBtn,
    cancelBtn,
  );
}

export function buildPickSelect(
  eventDoc: HostedEventDoc,
  rank: number,
  alreadyPicked: string[],
  participantMembers: Map<string, MemberLike>,
) {
  const available = eventDoc.participants.filter(
    (id: string) => !alreadyPicked.includes(id),
  );
  const options = available.slice(0, 25).map((id: string) => {
    const member = participantMembers.get(id);
    const label = member ? displayNameOf(member, id) : id;
    return { label: label.slice(0, 100), value: id };
  });

  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`event_pick_${eventDoc.eventId}_${rank}`)
      .setPlaceholder(`選擇第 ${rank} 名得獎者`)
      .addOptions(options)
      .setMinValues(1)
      .setMaxValues(1),
  );
}

// 自辦活動（主辦人自己出獎金）才需要逐名填金額；募資活動一律照固定比例分配。
export function buildAmountModal(
  eventDoc: HostedEventDoc,
  picks: string[],
  participantMembers: Map<string, GuildMember>,
) {
  const modal = new ModalBuilder()
    .setCustomId(`event_amounts_${eventDoc.eventId}`)
    .setTitle(`填入各名次獎金（≤ ${eventDoc.prizePool}）`.slice(0, 45));

  picks.forEach((userId, idx) => {
    const rank = idx + 1;
    const member = participantMembers.get(userId);
    const name = member?.displayName || member?.user?.username || userId;
    const input = new TextInputBuilder()
      .setCustomId(`prize_${rank}`)
      .setLabel(`第 ${rank} 名：${name}`.slice(0, 45))
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(10)
      .setPlaceholder("輸入正整數金額");
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(input),
    );
  });

  return modal;
}

export async function createEvent(client: Client, opts: CreateEventOpts) {
  const {
    guild,
    host,
    member,
    name,
    description,
    prizePool,
    rankCount,
    minParticipants,
    maxParticipants,
  } = opts;

  if (!client.hostedEventsCollection) {
    throw new Error("活動系統尚未啟動（資料庫未連線）");
  }

  if (rankCount < 1 || rankCount > MAX_RANK_COUNT) {
    throw new Error(`名次數需在 1 ~ ${MAX_RANK_COUNT} 之間。`);
  }
  if (prizePool < rankCount) {
    throw new Error("獎金池必須 ≥ 名次數（每名至少 1 credit）。");
  }
  if (minParticipants < 1) {
    throw new Error("最少人數需 ≥ 1。");
  }
  if (maxParticipants && maxParticipants < minParticipants) {
    throw new Error("最多人數不能小於最少人數。");
  }

  const before = await client.userCoinsCollection.findOne({
    userId: host.id,
    guildId: guild.id,
  });
  const balance = before?.totalCoins || 0;
  if (balance < prizePool) {
    throw new Error(
      `餘額不足！活動需鎖定 ${prizePool.toLocaleString()} credits，目前 ${balance.toLocaleString()}。`,
    );
  }

  const eventChannelId = guildChannelId(guild.id, "hostedEvents");
  const channel = eventChannelId
    ? await guild.channels.fetch(eventChannelId).catch(() => null)
    : null;
  if (!channel || !channel.isTextBased?.()) {
    throw new Error("找不到活動發布頻道，請管理員到網站的伺服器設定頁選擇「活動與問答」頻道。");
  }

  const eventId = newEventId(host.id);

  const debit = await grantCoins(client, {
    userId: host.id,
    guildId: guild.id,
    username: displayNameOf(member, host.username),
    avatarHash: host.avatar,
    amount: -prizePool,
    source: "event_host_lock",
    member,
    meta: { eventId, name },
  });
  if (!debit) {
    throw new Error("扣款失敗，活動未建立。");
  }

  const eventDoc: HostedEventDoc = {
    eventId,
    guildId: guild.id,
    channelId: channel.id,
    messageId: null,
    hostId: host.id,
    hostName: displayNameOf(member, host.username),
    name,
    description: description || null,
    prizePool,
    rankCount,
    minParticipants,
    maxParticipants: maxParticipants || null,
    participants: [],
    status: "RECRUITING" as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  try {
    const container = buildActiveContainer(
      eventDoc,
      guild,
    ).addActionRowComponents(buildActionRow(eventId));
    const msg = await channel.send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    eventDoc.messageId = msg.id;
    await client.hostedEventsCollection.insertOne(eventDoc);
    return { eventDoc, channel, message: msg };
  } catch (err) {
    await grantCoins(client, {
      userId: host.id,
      guildId: guild.id,
      amount: prizePool,
      source: "admin",
      meta: {
        reason: `event create rollback: ${eventId}`,
        operatorId: "system",
      },
    }).catch(() => {});
    throw err;
  }
}

// 建立活動的待確認草稿（扣款前）。key=token → { draft, hostId, ts }。
const pendingCreateDrafts = new Map<
  string,
  { draft: EventDraft; hostId: string; ts: number }
>();
const CREATE_DRAFT_TTL_MS = 5 * 60 * 1000;

function putCreateDraft(hostId: string, draft: EventDraft) {
  const token = crypto.randomBytes(6).toString("hex");
  pendingCreateDrafts.set(token, { draft, hostId, ts: Date.now() });
  return token;
}

export function takeCreateDraft(token: string) {
  const entry = pendingCreateDrafts.get(token);
  if (!entry) return null;
  pendingCreateDrafts.delete(token);
  if (Date.now() - entry.ts > CREATE_DRAFT_TTL_MS) return null;
  return entry;
}

// 驗證參數與餘額（與 createEvent 的前置檢查一致），通過則暫存草稿並回傳 token/餘額。
export async function prepareEventDraft(
  client: Client,
  opts: Omit<CreateEventOpts, "host" | "member"> & { hostId: string },
) {
  const {
    guild,
    hostId,
    name,
    description,
    prizePool,
    rankCount,
    minParticipants,
    maxParticipants,
  } = opts;

  if (!client.hostedEventsCollection) {
    throw new Error("活動系統尚未啟動（資料庫未連線）");
  }
  if (rankCount < 1 || rankCount > MAX_RANK_COUNT) {
    throw new Error(`名次數需在 1 ~ ${MAX_RANK_COUNT} 之間。`);
  }
  if (prizePool < rankCount) {
    throw new Error("獎金池必須 ≥ 名次數（每名至少 1 credit）。");
  }
  if (minParticipants < 1) {
    throw new Error("最少人數需 ≥ 1。");
  }
  if (maxParticipants && maxParticipants < minParticipants) {
    throw new Error("最多人數不能小於最少人數。");
  }

  const before = await client.userCoinsCollection.findOne({
    userId: hostId,
    guildId: guild.id,
  });
  const balance = before?.totalCoins || 0;
  if (balance < prizePool) {
    throw new Error(
      `餘額不足！活動需鎖定 ${prizePool.toLocaleString()} credits，目前 ${balance.toLocaleString()}。`,
    );
  }

  const draft = {
    name,
    description: description || null,
    prizePool,
    rankCount,
    minParticipants,
    maxParticipants: maxParticipants || null,
  };
  const token = putCreateDraft(hostId, draft);
  return { token, draft, balance };
}

export function buildCreateConfirmContainer(
  draft: EventDraft,
  balance: number,
  hostId: string,
  token: string,
) {
  const {
    name,
    description,
    prizePool,
    rankCount,
    minParticipants,
    maxParticipants,
  } = draft;
  const afterBalance = balance - prizePool;
  const capacity = maxParticipants
    ? `最少 ${minParticipants} 人・最多 ${maxParticipants} 人`
    : `最少 ${minParticipants} 人・無上限`;
  const prizePct = Math.round(getPrizeFeeRate() * 100);
  const exemptN = getPrizeFeeExemptParticipants();
  const refundPct = Math.round(getRefundFeeRate() * 100);

  return new ContainerBuilder()
    .setAccentColor(EMBED_COLOR_ACTIVE)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🎉 建立活動確認\n**${name}**${description ? `\n${description}` : ""}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**立即扣除並鎖定**：${prizePool.toLocaleString()} credits\n` +
          `**名次**：${rankCount} 名\n` +
          `**報名人數**：${capacity}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**目前餘額**：${balance.toLocaleString()} → 建立後 **${afterBalance.toLocaleString()}**`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 結算發獎時，參賽未滿 ${exemptN} 人每筆獎金抽 ${prizePct}%（達 ${exemptN} 人免收）；未發完的餘額退回你時抽 ${refundPct}%。防洗錢機制。`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`eventcreate_confirm_${hostId}_${token}`)
          .setLabel("確認建立")
          .setEmoji("✅")
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`eventcreate_cancel_${hostId}_${token}`)
          .setLabel("取消")
          .setEmoji("✖️")
          .setStyle(ButtonStyle.Secondary),
      ),
    );
}

// Components v2 訊息不能帶 content，確認/取消後的更新一律用單段 Container。
export function buildNoticeContainer(
  content: string,
  kind: "ok" | "warn" | "cancel" = "ok",
) {
  const color =
    kind === "cancel"
      ? EMBED_COLOR_CANCELLED
      : kind === "warn"
        ? 0x95a5a6
        : EMBED_COLOR_ACTIVE;
  return new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
}

export async function refreshEventMessage(client: Client, eventDoc: HostedEventDoc) {
  if (!eventDoc.channelId || !eventDoc.messageId) return null;
  // 活動卡片只會發在公會文字頻道，fetch 回來的 Channel 聯集窄化不到這點。
  const channel = (await client.channels
    .fetch(eventDoc.channelId)
    .catch(() => null)) as GuildTextBasedChannel | null;
  if (!channel) return null;
  const msg = await channel.messages
    .fetch(eventDoc.messageId)
    .catch(() => null);
  if (!msg) return null;

  const guild = eventDoc.guildId
    ? client.guilds.cache.get(eventDoc.guildId)
    : channel.guild || null;

  let container;
  if (eventDoc.status === "FUNDRAISING") {
    // status 是 FUNDRAISING 就一定是募資活動，funding 必定存在。
    container = fundraiseView.buildFundraisingContainer(
      eventDoc as FundraiseDoc,
      guild,
      {
        open: fundraise.isFundingOpen(eventDoc),
      },
    );
  } else if (eventDoc.status === "RECRUITING") {
    container = buildActiveContainer(eventDoc, guild).addActionRowComponents(
      buildActionRow(eventDoc.eventId, {
        recruitmentClosed: !!eventDoc.recruitmentClosed,
      }),
    );
  } else if (eventDoc.status === "SETTLED") {
    container = buildSettledContainer(eventDoc, guild);
  } else {
    container = buildCancelledContainer(eventDoc, guild);
  }

  await msg.edit({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
  return msg;
}

export async function toggleJoin(
  client: Client,
  eventDoc: WithId<HostedEventDoc>,
  userId: string,
) {
  if (eventDoc.recruitmentClosed) {
    return { action: "closed", doc: eventDoc };
  }
  const isJoined = eventDoc.participants.includes(userId);
  if (isJoined) {
    const updated = await client.hostedEventsCollection.findOneAndUpdate(
      { _id: eventDoc._id, status: "RECRUITING" },
      { $pull: { participants: userId }, $set: { updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    const doc = updated;
    if (!doc) return { action: "stale", doc: eventDoc };
    return { action: "leave", doc };
  }

  if (
    eventDoc.maxParticipants &&
    eventDoc.participants.length >= eventDoc.maxParticipants
  ) {
    return { action: "full", doc: eventDoc };
  }

  const filter: Filter<HostedEventDoc> = {
    _id: eventDoc._id,
    status: "RECRUITING",
  };
  if (eventDoc.maxParticipants) {
    filter[`participants.${eventDoc.maxParticipants - 1}`] = { $exists: false };
  }

  const updated = await client.hostedEventsCollection.findOneAndUpdate(
    filter,
    { $addToSet: { participants: userId }, $set: { updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  const doc = updated;
  if (!doc) return { action: "full", doc: eventDoc };
  return { action: "join", doc };
}

export async function setRecruitmentClosed(
  client: Client,
  eventDoc: WithId<HostedEventDoc>,
  closed: boolean,
) {
  const updated = await client.hostedEventsCollection.findOneAndUpdate(
    { _id: eventDoc._id, status: "RECRUITING" },
    { $set: { recruitmentClosed: !!closed, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  const doc = updated;
  if (!doc) {
    throw new Error("活動已不在報名階段。");
  }
  await refreshEventMessage(client, doc).catch(() => {});
  return doc;
}

// 募資活動取消：錢不是主辦人出的，所以全額原路退回贊助者，主辦人不抽成也不退款。
async function cancelFundedEvent(
  client: Client,
  eventDoc: WithId<HostedEventDoc>,
  actor: User,
) {
  const updated = await client.hostedEventsCollection.findOneAndUpdate(
    {
        _id: eventDoc._id,
        status: { $in: ["FUNDRAISING", "RECRUITING"] as HostedEventStatus[] },
      },
    {
      $set: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        updatedAt: new Date(),
        cancelledBy: actor.id,
      },
    },
    { returnDocument: "after" },
  );
  if (!updated) {
    throw new Error("活動已不在募資／報名階段，無法取消。");
  }

  const summary = await fundraise.refundAllDonors(client, updated);
  const withSummary = await client.hostedEventsCollection.findOneAndUpdate(
    { _id: eventDoc._id },
    { $set: { fundRefund: summary, updatedAt: new Date() } },
    { returnDocument: "after" },
  );

  const doc = withSummary || updated;
  const msg = await refreshEventMessage(client, doc).catch(() => null);

  if (msg) {
    const guild = doc.guildId ? client.guilds.cache.get(doc.guildId) : null;
    const audience = [
      ...new Set([
        ...doc.participants,
        ...(await fundraise.listDonors(client, doc.eventId)).map(
          (d) => d.userId,
        ),
      ]),
    ];
    const names = audience
      .map((id) => plainifyUserMentions(guild, `<@${id}>`))
      .join("、");
    await msg
      .reply({
        content:
          `🚫 募資活動「${doc.name}」已取消，${summary.refundedCoins.toLocaleString()} credits` +
          (summary.refundedItems > 0
            ? ` 與 ${summary.refundedItems.toLocaleString()} 件物品`
            : "") +
          `已全數退還 ${summary.donorCount} 位贊助者。` +
          (names ? `\n${names}` : ""),
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  return doc;
}

export async function cancelEvent(
  client: Client,
  eventDoc: WithId<HostedEventDoc>,
  actor: User,
  channel?: GuildTextBasedChannel | null,
) {
  if (eventDoc.funding) {
    return cancelFundedEvent(client, eventDoc, actor);
  }

  const { fee, net, rate } = computeRefundFee(eventDoc.prizePool);

  const updated = await client.hostedEventsCollection.findOneAndUpdate(
    { _id: eventDoc._id, status: "RECRUITING" },
    {
      $set: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        updatedAt: new Date(),
        cancelledBy: actor.id,
        refundFee: fee,
        refundNet: net,
        refundFeeRate: rate,
      },
    },
    { returnDocument: "after" },
  );
  const doc = updated;
  if (!doc) {
    throw new Error("活動已不在報名階段，無法取消。");
  }

  if (net > 0) {
    await grantCoins(client, {
      userId: eventDoc.hostId,
      guildId: eventDoc.guildId,
      amount: net,
      source: "event_refund",
      meta: {
        eventId: eventDoc.eventId,
        reason: "host_cancelled",
        gross: eventDoc.prizePool,
        fee,
        feeRate: rate,
      },
    }).catch((e) => {
      logger.error(
        `event refund failed for ${eventDoc.eventId}: ${e}`);
    });
  }

  const msg = await refreshEventMessage(client, doc);

  if (msg && doc.participants.length > 0) {
    const guild = doc.guildId ? client.guilds.cache.get(doc.guildId) : null;
    const names = doc.participants
      .map((id) => plainifyUserMentions(guild, `<@${id}>`))
      .join("、");
    const feeNote =
      fee > 0
        ? `（系統抽成 ${fee.toLocaleString()} credits，實際退還 ${net.toLocaleString()}）`
        : "";
    await msg
      .reply({
        content: `🚫 活動「${doc.name}」已由主辦人取消，獎金已退還。${feeNote}\n${names}`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  return doc;
}

export async function settleEvent(
  client: Client,
  eventDoc: WithId<HostedEventDoc>,
  picks: string[],
  // 募資活動的獎金由 fundraiseSplit 算，呼叫端會直接傳 null
  inputPrizes: number[] | null,
  winnerMembers?: Map<string, GuildMember> | null,
) {
  const funded = !!eventDoc.funding;
  const effectiveRanks = Math.min(
    eventDoc.rankCount,
    eventDoc.participants.length,
  );
  if (picks.length === 0 || picks.length !== effectiveRanks) {
    throw new Error("名次選擇不完整。");
  }

  // 募資活動不讓主辦人自己填金額：獎金與物品都照固定比例拆，且募資池必定全數發完。
  const prizes = funded
    ? fundraiseSplit.distribute(eventDoc.prizePool, effectiveRanks)
    : inputPrizes ?? [];
  if (prizes.length !== effectiveRanks) {
    throw new Error("獎金數量與名次不符。");
  }
  const minPrize = funded ? 0 : 1;
  for (const p of prizes) {
    if (!Number.isInteger(p) || p < minPrize) {
      throw new Error(`每個獎金需為 ≥ ${minPrize} 的整數。`);
    }
  }
  const total = prizes.reduce((a, b) => a + b, 0);
  if (!funded && total > eventDoc.prizePool) {
    throw new Error(
      `獎金總和 ${total.toLocaleString()} 超過鎖定獎金池 ${eventDoc.prizePool.toLocaleString()}。`,
    );
  }

  const itemPool = funded ? fundraise.itemPoolOf(eventDoc) : [];
  const itemsByRank = fundraiseSplit.splitItems(itemPool, effectiveRanks);

  if (winnerMembers) {
    for (const userId of picks) {
      const member = winnerMembers.get(userId);
      const tenure = checkServerTenure(member);
      if (!tenure.ok) {
        const name = member?.displayName || member?.user?.username || userId;
        throw new Error(
          `得獎者「${name}」加入伺服器未滿 ${tenure.minDays} 天，無法領獎（防洗錢）。請重新選擇得獎者。`,
        );
      }
    }
  }

  const participantCount = eventDoc.participants.length;
  const winners = picks.map((userId, idx) => {
    const gross = prizes[idx];
    const { fee: prizeFee, net: prizeNet } = computePrizeFee(
      gross,
      participantCount,
    );
    const items = itemsByRank.get(idx + 1) || [];
    return { userId, rank: idx + 1, prize: gross, prizeNet, prizeFee, items };
  });
  const prizeFeeTotal = winners.reduce((a, w) => a + w.prizeFee, 0);

  const unpaid = eventDoc.prizePool - total;
  const { fee, net, rate } = computeRefundFee(unpaid);

  const updated = await client.hostedEventsCollection.findOneAndUpdate(
    { _id: eventDoc._id, status: "RECRUITING" },
    {
      $set: {
        status: "SETTLED",
        settledAt: new Date(),
        updatedAt: new Date(),
        winners,
        totalPaid: total,
        prizeFeeTotal,
        refundFee: fee,
        refundNet: net,
        refundFeeRate: rate,
      },
    },
    { returnDocument: "after" },
  );
  const doc = updated;
  if (!doc) {
    throw new Error("活動狀態已改變，無法結算。");
  }

  for (const w of winners) {
    if (w.prizeNet > 0) {
      await grantCoins(client, {
        userId: w.userId,
        guildId: eventDoc.guildId,
        amount: w.prizeNet,
        source: "event_prize",
        meta: {
          eventId: eventDoc.eventId,
          rank: w.rank,
          hostId: eventDoc.hostId,
          amount: w.prizeNet,
          gross: w.prize,
          fee: w.prizeFee,
        },
      }).catch((e) => {
        logger.error(
          `event prize payout failed (${eventDoc.eventId} rank ${w.rank}): ${e}`
            );
      });
    }
    for (const item of w.items) {
      await itemRegistry
        .grant(client, w.userId, eventDoc.guildId, item.value, item.qty)
        .catch((e) => {
          logger.error(
            `event item payout failed (${eventDoc.eventId} rank ${w.rank} ${item.value}): ${e}`
              );
        });
    }
  }

  if (funded) {
    await fundraise.payHostRetention(client, doc);
  }

  fireEventPayoutCheck(client, {
    guildId: eventDoc.guildId,
    hostId: eventDoc.hostId,
    winnerIds: picks,
  });

  if (net > 0) {
    await grantCoins(client, {
      userId: eventDoc.hostId,
      guildId: eventDoc.guildId,
      amount: net,
      source: "event_refund",
      meta: {
        eventId: eventDoc.eventId,
        reason: "leftover",
        gross: unpaid,
        fee,
        feeRate: rate,
      },
    }).catch((e) => {
      logger.error(`event leftover refund failed: ${e}`);
    });
  }

  const msg = await refreshEventMessage(client, doc);

  if (msg) {
    const guild = doc.guildId ? client.guilds.cache.get(doc.guildId) : null;
    const medals = ["🥇", "🥈", "🥉", "🏅", "🏅"];
    const lines = winners.map((w) => {
      const feeNote =
        w.prizeFee > 0 ? `（已扣防洗錢 ${w.prizeFee.toLocaleString()}）` : "";
      const itemNote = fundraiseView.formatItemPool(w.items);
      return (
        `${medals[w.rank - 1] || "🏅"} 第 ${w.rank} 名 ${plainifyUserMentions(guild, `<@${w.userId}>`)} — ${w.prizeNet.toLocaleString()} credits${feeNote}` +
        (itemNote ? `\n　└ 🎁 ${itemNote}` : "")
      );
    });
    let tail = "";
    if (funded) {
      const retention = doc.funding?.retentionAmount || 0;
      tail =
        retention > 0
          ? `\n（主辦人保留 ${retention.toLocaleString()} credits，其餘已全數發出）`
          : "\n（募資款已全數發出）";
    }
    if (unpaid > 0) {
      tail = `\n（剩餘 ${unpaid.toLocaleString()} 未發出`;
      if (fee > 0) {
        tail += `，系統抽成 ${fee.toLocaleString()}，退回主辦人 ${net.toLocaleString()}`;
      } else {
        tail += `，已退回主辦人 ${net.toLocaleString()}`;
      }
      tail += "）";
    }
    await msg
      .reply({
        content: `🏆 活動「${doc.name}」結算完成\n${lines.join("\n")}${tail}`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  return doc;
}
