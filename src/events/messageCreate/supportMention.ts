import { MessageFlags } from "discord.js";
import type { Client, ContainerBuilder, Message, TextChannel } from "discord.js";

import { support } from "../../config";
import { guildCommandIds } from "../../features/guildSettings/commandRegistry";
import { answerQuestion } from "../../features/support/aiAnswer";
import { isSupportOpen } from "../../features/support/apiKey";
import { isAiAvailable } from "../../features/support/claude";
import { docsForQuestion } from "../../features/support/docs";
import { findByKeyword } from "../../features/support/keywordAnswer";
import { buildKnowledge } from "../../features/support/knowledge";
import { takeQuestion } from "../../features/support/limits";
import { extractQuestion } from "../../features/support/question";
import { isTicketChannel } from "../../features/support/ticketChannel";
import {
  buildAiContainer,
  buildChatText,
  buildIntroContainer,
  buildKeywordContainer,
  buildLimitContainer,
  buildTooLongContainer,
} from "../../features/support/view";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const reply = (message: Message, body: ContainerBuilder | string) =>
  message.reply({
    ...(typeof body === "string"
      ? { content: body }
      : { components: [body], flags: MessageFlags.IsComponentsV2 as const }),
    allowedMentions: { parse: [], repliedUser: false },
  });

async function answer(message: Message, question: string) {
  const knowledge = buildKnowledge(message.guildId);
  const ids = await guildCommandIds(message.guild);
  if (isAiAvailable(message.guildId!)) {
    if ("sendTyping" in message.channel) await message.channel.sendTyping().catch(() => {});
    const result = await answerQuestion(message.guildId!, question, knowledge, await docsForQuestion(question, knowledge));
    if (result?.chat) return buildChatText(result, knowledge, ids);
    if (result) return buildAiContainer(result, knowledge, ids);
  }
  return buildKeywordContainer(findByKeyword(question, knowledge), ids);
}

async function supportMention(client: Client, message: Message) {
  if (!support.enabled || message.author.bot || message.system) return;
  if (!isSupportOpen(message.guildId)) return;
  const question = extractQuestion(message, client.user!.id);
  if (question === null) return;
  // 支援的票務由 supportTicket 處理；申訴等其他票務的內容不能送給 AI
  if (isTicketChannel(message.channel as TextChannel)) return;

  try {
    const limit = takeQuestion(message.guildId!, message.author.id);
    if (!limit.ok) {
      if (!limit.notify) return;
      const notice = await reply(message, buildLimitContainer(limit));
      setTimeout(() => notice.delete().catch(() => {}), support.noticeDeleteSeconds * 1000).unref();
      return;
    }
    if (!question) {
      await reply(message, buildIntroContainer());
      return;
    }
    const length = [...question].length;
    await reply(
      message,
      length > support.maxQuestionLength ? buildTooLongContainer(length) : await answer(message, question),
    );
  } catch (error) {
    logger.error(`客服回覆失敗：\n${error}\n${errStack(error)}`);
  }
}

export = supportMention;
