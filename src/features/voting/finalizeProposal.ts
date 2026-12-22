import "colors";
import {
  ContainerBuilder,
  TextDisplayBuilder,
  EmbedBuilder,
  MessageFlags,
} from "discord.js";
import * as config from "../../config";
import {
  calculateVoteResult,
  createResultContainer,
} from "./calculateResult";
import type { Client, TextChannel } from "discord.js";
import type { WithId } from "mongodb";
import type { VotingProposalDoc, VoteResult } from "../../types/db";
import type { VoteTemplate } from "./types";

const TICKET_AUTOCLOSE_MS = 5 * 60 * 1000;

type ResultOpts = {
  reason?: string;
  endedBy?: string | null;
  passed?: boolean;
};

/** Components v2 的元件樹是巢狀的 raw JSON，這裡只在意 type 與 components */
interface RawComponent {
  type: number;
  components?: RawComponent[];
  [key: string]: unknown;
}

// 遞迴走訪 Components v2 元件樹，把所有按鈕（type 2）設為 disabled
function disableButtons(component: RawComponent): RawComponent {
  if (component.type === 2) {
    return { ...component, disabled: true };
  }
  if (Array.isArray(component.components)) {
    return {
      ...component,
      components: component.components.map(disableButtons),
    };
  }
  return component;
}

// 統一的投票結算入口：給定 proposal 和原因，更新訊息、通知 ticket、寫 DB、排程關 ticket。
// reason: "expired" | "manual_end" | "cancelled"
export async function finalizeProposal(
  client: Client,
  proposal: WithId<VotingProposalDoc>,
  opts: { reason?: string; endedBy?: string | null } = {},
) {
  const reason = opts.reason || "expired";
  const endedBy = opts.endedBy || null;

  const templates = config.voting.templates as unknown as Record<
    string,
    VoteTemplate | undefined
  >;
  const template = templates[proposal.templateKey];
  if (!template) {
    console.log(
      `[ERROR] finalizeProposal 找不到模板：${proposal.templateKey}（voteId=${proposal.voteId}）`
        .red,
    );
    return null;
  }

  const guild = await client.guilds.fetch(proposal.guildId).catch(() => null);
  if (!guild) {
    console.log(`[ERROR] 找不到 guild ${proposal.guildId}`.red);
    return null;
  }

  const result =
    reason === "cancelled"
      ? { passed: false, reason: "已取消", voteCounts: {}, totalScore: 0, totalVotes: 0 }
      : calculateVoteResult(proposal, template);

  const passed = reason === "cancelled" ? false : result.passed;

  // 更新投票訊息：取消 → 換成取消通知；正常結束 → 保留原內容、僅停用按鈕（結果由 embed 公告）
  // 投票一定發在文字頻道（proposal.channelId 來自發起當下的 votingChannel）
  const votingChannel = (await guild.channels
    .fetch(proposal.channelId)
    .catch(() => null)) as TextChannel | null;
  if (votingChannel) {
    try {
      const voteMessage = await votingChannel.messages.fetch(proposal.messageId);
      if (reason === "cancelled") {
        const resultContainer = createResultContainer(proposal, template, result, {
          reason,
        });
        await voteMessage.edit({
          components: [resultContainer],
          flags: MessageFlags.IsComponentsV2,
        });
      } else {
        const disabledComponents = voteMessage.components.map((c) =>
          disableButtons(c.toJSON() as unknown as RawComponent),
        );
        await voteMessage.edit({
          components: disabledComponents,
          flags: MessageFlags.IsComponentsV2,
        });
      }
    } catch (error) {
      console.log(`[ERROR] 更新投票訊息時出錯：\n${error}`.red);
    }
  }

  // 通知票務頻道
  // 票務頻道同樣一定是文字頻道（由票務系統自己建立）
  const ticketChannel = (proposal.ticketChannelId
    ? await guild.channels.fetch(proposal.ticketChannelId).catch(() => null)
    : null) as TextChannel | null;

  if (ticketChannel) {
    try {
      await notifyTicketChannel(client, ticketChannel, proposal, template, result, {
        reason,
        passed,
      });

      // 未通過或被取消 → 5 分鐘後自動關閉
      if (!passed) {
        scheduleTicketClose(ticketChannel);
      }
    } catch (error) {
      console.log(`[ERROR] 通知票務頻道時出錯：\n${error}`.red);
    }
  }

  // 結算後於投票頻道公告結果（成功 / 失敗都發，取消不發）
  if (reason !== "cancelled" && votingChannel) {
    try {
      await announceResult(votingChannel, proposal, template, result, {
        reason,
        endedBy,
        passed,
      });
    } catch (error) {
      console.log(`[ERROR] 於投票頻道公告結果時出錯：\n${error}`.red);
    }
  }

  // 更新資料庫
  const update: Record<string, unknown> = {
    finalizedAt: new Date(),
    finalResult: result,
  };
  if (reason === "cancelled") {
    update.status = "CANCELLED";
    update.cancelledAt = new Date();
    if (endedBy) update.cancelledBy = endedBy;
  } else {
    update.status = passed ? "PASSED" : "FAILED";
    if (reason === "manual_end") {
      update.endedEarly = true;
      if (endedBy) update.endedBy = endedBy;
    }
  }

  await client.votingProposalsCollection.updateOne(
    { _id: proposal._id },
    { $set: update },
  );

  console.log(
    `[VOTE] 投票 ${proposal.voteId} 已結算（${reason}）：${
      reason === "cancelled" ? "取消" : passed ? "通過 ✅" : "未通過 ❌"
    }`.cyan,
  );

  return { passed, result };
}

async function notifyTicketChannel(
  client: Client,
  ticketChannel: TextChannel,
  proposal: VotingProposalDoc,
  template: VoteTemplate,
  result: VoteResult,
  opts: ResultOpts,
) {
  const { reason, passed } = opts;
  const proposer = await client.users.fetch(proposal.proposerId).catch(() => null);
  const proposerMention = proposer ? `<@${proposal.proposerId}>` : "提案人";
  const title = proposal.title || proposal.gameName || "提案";
  const nowEpoch = Math.floor(Date.now() / 1000);

  let container: ContainerBuilder;

  if (reason === "cancelled") {
    container = new ContainerBuilder()
      .setAccentColor(0xff0000)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 🗑️ 投票已被取消\n` +
            `${proposerMention}，您的提案【${title}】投票已被管理員取消。\n\n` +
            `**投票類型：** ${template.name}\n` +
            `**取消原因：** 管理員手動取消\n\n` +
            `此票務將在 5 分鐘後自動關閉。`,
        ),
      );
  } else if (passed) {
    const suffix = reason === "manual_end" ? "（管理員提早結束）" : "";
    container = new ContainerBuilder()
      .setAccentColor(0x00ff00)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 🎉 恭喜！您的提案已通過\n` +
            `${proposerMention}，您的提案【${title}】已獲得通過！\n\n` +
            `**投票類型：** ${template.name}\n` +
            `**結果：** ✅ 通過${suffix}\n` +
            `**原因：** ${result.reason}`,
        ),
      );

    const maxWeight = Math.max(...template.buttons.map((b) => b.weight || 0));
    const highInterestBtn = template.buttons.find(
      (btn) => (btn.weight || 0) === maxWeight,
    );
    if (
      highInterestBtn &&
      (proposal.votes?.[highInterestBtn.id]?.length ?? 0) > 0
    ) {
      const participantMentions = proposal.votes[highInterestBtn.id]
        .map((id) => `<@${id}>`)
        .join(", ");
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${highInterestBtn.emoji} ${highInterestBtn.label}名單**\n${participantMentions}`,
        ),
      );
    }

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "**📢 下一步**\n管理員將根據提案類型進行後續處理。",
      ),
    );
  } else {
    const suffix = reason === "manual_end" ? "（管理員提早結束）" : "";
    container = new ContainerBuilder()
      .setAccentColor(0xff0000)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 😔 很遺憾，您的提案未通過\n` +
            `${proposerMention}，您的提案【${title}】未達到通過門檻。\n\n` +
            `**投票類型：** ${template.name}\n` +
            `**結果：** ❌ 未通過${suffix}\n` +
            `**原因：** ${result.reason}\n\n` +
            `此票務將在 5 分鐘後自動關閉。`,
        ),
      );
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# <t:${nowEpoch}:R>`),
  );

  await ticketChannel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  });
}

function scheduleTicketClose(ticketChannel: TextChannel) {
  const t = setTimeout(async () => {
    try {
      const channelExists = await ticketChannel.guild.channels
        .fetch(ticketChannel.id)
        .catch(() => null);
      if (!channelExists) return;

      const closeContainer = new ContainerBuilder()
        .setAccentColor(0xff0000)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "# 🔒 票務自動關閉\n此票務因提案結束而自動關閉。\n頻道將在 5 秒後刪除。",
          ),
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
          ),
        );

      await ticketChannel
        .send({
          components: [closeContainer],
          flags: MessageFlags.IsComponentsV2,
        })
        .catch(() => null);

      const t2 = setTimeout(async () => {
        try {
          await ticketChannel.delete();
        } catch (error) {
          console.log(`[ERROR] 刪除票務頻道時出錯：\n${error}`.red);
        }
      }, 5000);
      t2.unref?.();
    } catch (error) {
      console.log(`[ERROR] 自動關閉票務時出錯：\n${error}`.red);
    }
  }, TICKET_AUTOCLOSE_MS);
  t.unref?.();
}

async function announceResult(
  votingChannel: TextChannel,
  proposal: VotingProposalDoc,
  template: VoteTemplate,
  result: VoteResult,
  opts: ResultOpts,
) {
  const { reason, endedBy, passed } = opts;
  const title = proposal.title || proposal.gameName || "提案";
  const suffix = reason === "manual_end" ? "（管理員提早結束）" : "";

  const buttonLines = template.buttons.map(
    (btn) => `${btn.emoji} ${btn.label}：**${result.voteCounts[btn.id] || 0}** 人`,
  );

  const fields: { name: string; value: string; inline?: boolean }[] = [
    { name: "📋 投票類型", value: template.name, inline: true },
    {
      name: "📊 結算",
      value: passed ? `✅ 通過${suffix}` : `❌ 未通過${suffix}`,
      inline: true,
    },
  ];

  if (endedBy) {
    fields.push({ name: "🔧 操作者", value: `<@${endedBy}>`, inline: true });
  }

  fields.push({
    name: "🗳️ 投票結果",
    value:
      buttonLines.join("\n") +
      (result.totalScore > 0 ? `\n**總分**：${result.totalScore} 分` : ""),
  });

  fields.push({ name: "📝 說明", value: result.reason || "—" });

  if (proposal.showVoters && passed) {
    const maxWeight = Math.max(...template.buttons.map((b) => b.weight || 0));
    const highInterestBtn = template.buttons.find(
      (btn) => (btn.weight || 0) === maxWeight,
    );
    if (highInterestBtn && (proposal.votes?.[highInterestBtn.id]?.length ?? 0) > 0) {
      const mentions = proposal.votes[highInterestBtn.id]
        .map((id) => `<@${id}>`)
        .join("、");
      fields.push({
        name: `${highInterestBtn.emoji} ${highInterestBtn.label}名單`,
        value: mentions.slice(0, 1024),
      });
    }
  }

  const embed = new EmbedBuilder()
    .setColor(passed ? 0x2ecc71 : 0xe74c3c)
    .setTitle(`${passed ? "✅ 提案通過" : "❌ 提案未通過"}：${title}`)
    .addFields(fields)
    .setFooter({ text: `投票 ID：${proposal.voteId}` })
    .setTimestamp();

  await votingChannel.send({ embeds: [embed] });
}
