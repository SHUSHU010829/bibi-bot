import { MessageFlags } from "discord.js";
import type { Client, ContainerBuilder, Message, TextChannel } from "discord.js";

import { suggestion, support } from "../../config";
import { guildCommandIds } from "../../features/guildSettings/commandRegistry";
import { isSupportOpen, supportApiKey } from "../../features/support/apiKey";
import { relevantDocs } from "../../features/support/docs";
import { buildKnowledge } from "../../features/support/knowledge";
import { takeTicketReply } from "../../features/support/limits";
import { messageText } from "../../features/support/question";
import { activeReports, recordReport } from "../../features/support/reportService";
import { clipStart, withoutLinks } from "../../features/support/text";
import { parseTicket, type TicketInfo } from "../../features/support/ticketChannel";
import { isStaffMessage, isTakenOver, markTakenOver } from "../../features/support/ticketTakeover";
import { findDuplicate, triageTicket } from "../../features/support/ticketTriage";
import { buildTicketAnswerContainer, buildTicketReportContainer } from "../../features/support/view";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const RAW_LENGTH = 600;
const waiting = new Map<string, NodeJS.Timeout>();

async function processTicket(client: Client, channel: TextChannel, ticket: TicketInfo) {
  const { guildId } = channel;
  if (await isTakenOver(client, channel.id)) return;
  const recent = [...(await channel.messages.fetch({ limit: support.ticket.historyMessages })).values()].reverse();
  const human = recent.filter((m) => !m.author.bot && !m.system);
  // 機器人離線時管理團隊發的言沒有即時記到，從紀錄補上
  for (const m of human) {
    if (!(await isStaffMessage(client, m, ticket))) continue;
    await markTakenOver(client, guildId, channel.id);
    return;
  }

  const own = (m: Message) => m.author.id === client.user!.id;
  const lines = recent
    .filter((m) => own(m) || human.includes(m))
    .map((m) => ({ own: own(m), text: messageText(m) }))
    .filter((l) => l.text);
  const playerText = lines.filter((l) => !l.own).map((l) => l.text).join("\n");
  if (!playerText) return;

  // 等待 AI 的期間管理團隊可能剛好開口，送出前要再確認一次
  const reply = async (container: ContainerBuilder) => {
    if (await isTakenOver(client, channel.id)) return;
    await channel.send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  };

  const knowledge = buildKnowledge(guildId);
  // 從最新的往回留，太長時捨棄的是舊訊息
  const conversation = clipStart(
    lines.map((l) => `${l.own ? "客服" : "玩家"}：${l.text}`).join("\n"),
    support.ticket.maxTranscriptLength,
  );
  const result = takeTicketReply(channel.id)
    ? await triageTicket(guildId, conversation, knowledge, await relevantDocs(playerText, knowledge))
    : null;

  if (!result) {
    // 開單時說過會交給管理員，AI 沒有結果或次數用完時就留下原文
    const draft = {
      kind: "unsorted" as const,
      title: `未整理的回報（${suggestion.types[ticket.typeKey as keyof typeof suggestion.types].label}）`,
      summary: clipStart(withoutLinks(playerText), RAW_LENGTH) || "（只有附件或連結，請直接看票務）",
    };
    await recordReport(client, guildId, channel.id, draft, null);
    return;
  }
  if (result.kind === "other") return;
  if (result.kind === "question") {
    const ids = await guildCommandIds(channel.guild);
    await reply(buildTicketAnswerContainer(result.answer, knowledge, ids));
    return;
  }
  const { kind, title, summary, followUp } = result;
  const duplicateOf = await findDuplicate(guildId, result, await activeReports(client, guildId));
  await recordReport(client, guildId, channel.id, { kind, title, summary }, duplicateOf);
  await reply(buildTicketReportContainer({ kind, title, summary, followUp }));
}

/** 玩家常把一件事拆成好幾則訊息，等他停下來再一次處理。 */
async function supportTicket(client: Client, message: Message) {
  if (!support.enabled || message.author.bot || message.system || !message.inGuild()) return;
  const ticket = parseTicket(message.channel as TextChannel);
  if (!ticket || !isSupportOpen(message.guildId) || !supportApiKey(message.guildId)) return;

  const channel = message.channel as TextChannel;
  try {
    if (await isStaffMessage(client, message, ticket)) {
      clearTimeout(waiting.get(channel.id));
      waiting.delete(channel.id);
      await markTakenOver(client, message.guildId, channel.id);
      return;
    }
  } catch (error) {
    logger.error(`票務客服判斷發言者失敗：\n${error}\n${errStack(error)}`);
    return;
  }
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
