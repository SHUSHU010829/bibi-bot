import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} from "discord.js";
import { randomUUID } from "crypto";
import * as config from "../../../config";
import { errStack } from "../../../utils/errorInfo";
import type {
  ChatInputCommandInteraction,
  Client,
  Guild,
  SendableChannels,
  TextChannel,
} from "discord.js";
import type { VoteTemplate } from "../../voting/types";
import logger = require("../../../utils/logger");

function getTemplateColor(templateKey: string) {
  const colors: Record<string, number> = {
    game_create: 0x00ff00,
    game_archive: 0xff9900,
    game_server: 0x1abc9c,
    event: 0x9b59b6,
    rule_change: 0x3498db,
    general: 0x95a5a6,
  };
  return colors[templateKey] || 0x0099ff;
}

async function handleVoteCreate(client: Client, interaction: ChatInputCommandInteraction) {
  try {
    const guild = interaction.guild as Guild;
    const templateKey = interaction.options.getString("template", true);
    const title = interaction.options.getString("title", true);
    const customDescription = interaction.options.getString("description");
    const duration =
      interaction.options.getInteger("duration") ||
      config.voting.defaultDurationHours;
    const customChannel = interaction.options.getChannel("channel");
    const showVoters = interaction.options.getBoolean("show_voters") || false;

    const template = (config.voting.templates as Record<string, VoteTemplate | undefined>)[templateKey];
    if (!template) {
      return interaction.reply({
        content: "❌ 找不到指定的投票模板！",
        flags: MessageFlags.Ephemeral,
      });
    }

    let votingChannel: SendableChannels | null = null;
    if (customChannel) {
      // 指令的 channel 參數可能選到分類 / 語音頻道；真的不能發時下面的 send 會丟出去被 catch
      votingChannel = customChannel as unknown as SendableChannels;
    } else {
      const votingChannelId = config.voting.votingChannelId;
      if (!votingChannelId || votingChannelId === "YOUR_VOTING_CHANNEL_ID") {
        return interaction.reply({
          content:
            "❌ 投票頻道尚未設置！請在 config.json 中設置 voting.votingChannelId 或使用 channel 參數指定頻道。",
          flags: MessageFlags.Ephemeral,
        });
      }
      votingChannel = (await guild.channels.fetch(votingChannelId)) as SendableChannels | null;
    }

    if (!votingChannel) {
      return interaction.reply({
        content: "❌ 找不到投票頻道！請檢查配置。",
        flags: MessageFlags.Ephemeral,
      });
    }

    // 這支指令只在伺服器的文字頻道內可用
    const channel = interaction.channel as TextChannel;
    const isTicketChannel = channel.name.startsWith("ticket-");
    let ticketChannelId: string | null = null;
    let proposerId = interaction.user.id;

    if (isTicketChannel) {
      ticketChannelId = channel.id;
      const ticketCreatorMatch = channel.topic?.match(/票務創建者：(\d+)/);
      if (ticketCreatorMatch) {
        proposerId = ticketCreatorMatch[1];
      }
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const proposer = await guild.members.fetch(proposerId);
    const embedColor = getTemplateColor(templateKey);

    let description = customDescription || template.description;
    description = `由 ${proposer} 提出\n\n${description}`;

    const buttons = new ActionRowBuilder<ButtonBuilder>();
    for (const btn of template.buttons) {
      buttons.addComponents(
        new ButtonBuilder()
          .setCustomId(`vote_${templateKey}_${btn.id}`)
          .setLabel(btn.label)
          .setEmoji(btn.emoji)
          .setStyle(ButtonStyle[btn.style as keyof typeof ButtonStyle]),
      );
    }

    const votingContainer = new ContainerBuilder()
      .setAccentColor(embedColor)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${template.emoji} 提案：${title}\n${description}`,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**📋 投票類型**：${template.name}\n` +
            `**⏰ 投票時間**：${duration} 小時\n` +
            `**📅 截止時間**：<t:${Math.floor(Date.now() / 1000) + duration * 3600}:R>`,
        ),
      )
      .addActionRowComponents(buttons)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 提案人：${proposer.user.tag} ・ <t:${Math.floor(Date.now() / 1000)}:R>`,
        ),
      );

    const voteMessage = await votingChannel.send({
      components: [votingContainer],
      flags: MessageFlags.IsComponentsV2,
    });

    const voteId = randomUUID();
    const expiresAt = new Date(Date.now() + duration * 60 * 60 * 1000);

    const votes: Record<string, string[]> = {};
    for (const btn of template.buttons) {
      votes[btn.id] = [];
    }

    const proposalData = {
      voteId,
      ticketChannelId,
      proposerId,
      title,
      templateKey,
      customDescription,
      status: "VOTING" as const,
      messageId: voteMessage.id,
      channelId: votingChannel.id,
      guildId: interaction.guildId as string,
      votes,
      showVoters,
      createdAt: new Date(),
      expiresAt,
      duration,
    };

    await client.votingProposalsCollection.insertOne(proposalData);

    let replyContent = `✅ 投票已發起！\n\n🗳️ 投票連結：${voteMessage.url}\n⏰ 投票將在 ${duration} 小時後結束`;

    await interaction.editReply({
      content: replyContent,
    });

    if (isTicketChannel) {
      const ticketContainer = new ContainerBuilder()
        .setAccentColor(0x0099ff)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# 📢 投票已發起\n` +
              `${proposer}，您的提案已進入投票階段！\n\n` +
              `**提案標題：** ${title}\n` +
              `**投票類型：** ${template.name}\n\n` +
              `[點擊此處前往投票](${voteMessage.url})`,
          ),
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
          ),
        );

      await channel.send({
        components: [ticketContainer],
        flags: MessageFlags.IsComponentsV2,
      });
    }
  } catch (error) {
    logger.error(`發起投票時出錯：\n${error}\n${errStack(error)}`);
    throw error;
  }
}

export async function run(client: Client, interaction: ChatInputCommandInteraction) {
  try {
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === "create") {
      await handleVoteCreate(client, interaction);
    }
  } catch (error) {
    logger.error(`vote 指令執行時出錯：\n${error}\n${errStack(error)}`);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: "❌ 執行指令時發生錯誤！",
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
