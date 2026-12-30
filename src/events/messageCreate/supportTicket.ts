import { MessageFlags, PermissionFlagsBits } from "discord.js";
import type { Client, ContainerBuilder, Message, TextChannel } from "discord.js";

import { suggestion, support } from "../../config";
import { guildCommandIds } from "../../features/guildSettings/commandRegistry";
import { isSupportOpen, supportApiKey } from "../../features/support/apiKey";
import { relevantDocs } from "../../features/support/docs";
import { buildKnowledge } from "../../features/support/knowledge";
import { takeTicketReply } from "../../features/support/limits";
import { messageText } from "../../features/support/question";
import { activeReports, recordReport } from "../../features/support/reportService";
import { parseTicket, type TicketInfo } from "../../features/support/ticketChannel";
import { triageTicket } from "../../features/support/ticketTriage";
import { buildTicketAnswerContainer, buildTicketReportContainer } from "../../features/support/view";
import { errStack } from "../../utils/errorInfo";
import { hasRole } from "../../utils/memberRoles";
import { loadPanels } from "../../utils/suggestionPanelsStore";
import logger = require("../../utils/logger");

const waiting = new Map<string, NodeJS.Timeout>();

async function supportRoleIds(client: Client, guildId: string): Promise<string[]> {
  const { panels } = await loadPanels(client);
  return [
    suggestion.supportRoleId,
    ...Object.values(panels).filter((p) => p.guildId === guildId).map((p) => p.supportRoleId),
  ].filter((id): id is string => !!id);
}

/** 開單人自己就算是管理員，在自己的單裡也當成玩家。 */
function isStaff(message: Message, ticket: TicketInfo, roleIds: string[]): boolean {
  if (message.author.id === ticket.ownerId) return false;
  return (
    !!message.member?.permissions.has(PermissionFlagsBits.ManageChannels) ||
    roleIds.some((id) => hasRole(message.member, id))
  );
}

const send = (channel: TextChannel, container: ContainerBuilder) =>
  channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });

async function processTicket(client: Client, channel: TextChannel, ticket: TicketInfo) {
  const { guildId } = channel;
  const recent = [...(await channel.messages.fetch({ limit: support.ticket.historyMessages })).values()].reverse();
  const roleIds = await supportRoleIds(client, guildId);
  const human = recent.filter((m) => !m.author.bot && !m.system);
  // 管理團隊已經接手就不插話
  if (human.some((m) => isStaff(m, ticket, roleIds))) return;

  const own = (m: Message) => m.author.id === client.user!.id;
  const lines = recent
    .filter((m) => own(m) || human.includes(m))
    .map((m) => ({ own: own(m), text: messageText(m) }))
    .filter((l) => l.text);
  const playerText = lines.filter((l) => !l.own).map((l) => l.text).join("\n");
  if (!playerText) return;
  if (!takeTicketReply(channel.id)) return;

  // 從最新的往回留，太長時捨棄的是舊訊息
  const conversation = lines
    .map((l) => `${l.own ? "客服" : "玩家"}：${l.text}`)
    .join("\n")
    .slice(-support.ticket.maxTranscriptLength);
  const knowledge = buildKnowledge(guildId);
  const docs = await relevantDocs(playerText, knowledge);
  const result = await triageTicket(guildId, conversation, knowledge, docs, await activeReports(client, guildId));

  if (!result) {
    // AI 沒有結果時不能讓錯誤回報就這樣不見，先把原文留給管理員看
    if (support.ticket.keepRawReportTypes.includes(ticket.typeKey)) {
      const draft = { kind: "unsorted" as const, title: `未整理：#${channel.name}`, summary: playerText.slice(-600) };
      await recordReport(client, guildId, channel.id, draft, null);
    }
    return;
  }
  if (result.kind === "other") return;
  if (result.kind === "question") {
    const ids = await guildCommandIds(channel.guild);
    await send(channel, buildTicketAnswerContainer(result.answer, knowledge, ids));
    return;
  }
  const { kind, title, summary, followUp, duplicateOf } = result;
  await recordReport(client, guildId, channel.id, { kind, title, summary }, duplicateOf);
  await send(channel, buildTicketReportContainer({ kind, title, summary, followUp }));
}

/** 玩家常把一件事拆成好幾則訊息，等他停下來再一次處理。 */
async function supportTicket(client: Client, message: Message) {
  if (!support.enabled || message.author.bot || message.system) return;
  const ticket = parseTicket(message.channel as TextChannel);
  if (!ticket || !isSupportOpen(message.guildId) || !supportApiKey(message.guildId)) return;

  const channel = message.channel as TextChannel;
  clearTimeout(waiting.get(channel.id));
  const timer = setTimeout(() => {
    waiting.delete(channel.id);
    processTicket(client, channel, ticket).catch((error) => {
      logger.error(`票務客服處理失敗：\n${error}\n${errStack(error)}`);
    });
  }, support.ticket.waitSeconds * 1000);
  waiting.set(channel.id, timer);
}

export = Object.assign(supportTicket, { processTicket });
