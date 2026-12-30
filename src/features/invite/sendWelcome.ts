import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SectionBuilder,
  ThumbnailBuilder,
  MessageFlags,
} from "discord.js";
import { inviteSystem, welcomeSystem } from "../../config";
import { COIN_EMOJI } from "../../constants/coin";
import * as notifyPrefs from "../notify/notifyPrefs";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");
import type {
  Client,
  Guild,
  GuildMember,
  SendableChannels,
  User,
} from "discord.js";

interface WelcomeInput {
  guild: Guild;
  member?: GuildMember | null;
  invitee: User;
  inviter?: User | null;
  welcomeAmount?: number;
  inviterReward?: number;
  activeCount?: number;
  cappedByDaily?: boolean;
  stayPlan?: boolean;
}

const ACCENT = welcomeSystem?.accentColor ?? 0x57f287;

const pick = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)];

// 公告開場白（隨機，讓每次入群不一樣）
const CHANNEL_TAGLINES = [
  "來啦，全體起立鼓掌 👏",
  "閃亮登場，麻煩掌聲伺候 🌟",
  "新血加入，全村士氣 +10 💪",
  "又有人被騙…呃我是說，被邀請進來了 🎣",
  "貴客到，紅毯鋪起來 🎩",
  "歡迎這位勇者降臨本服 ⚔️",
  "嗶嗶！偵測到一位可愛的新成員 🚨",
  "恭喜本服喜獲新成員一枚 🎁",
];

// 私訊開場白（{name} 會換成顯示名稱）
const DM_GREETINGS = [
  "嗨 {name}，很高興你來，先喝杯歡迎飲料 🥤",
  "{name} 你終於來了，這裡的座位幫你留好了 🪑",
  "歡迎 {name}！江湖險惡，但這裡有錢可以賺 💰",
  "{name} 上線！準備好開啟你的發財之路了嗎 🚀",
  "哈囉 {name}，先別急著潛水，玩法可多了 🤿",
];

function buildChannelContainer({
  invitee,
  inviter,
  welcomeAmount,
}: {
  invitee: User;
  inviter?: User | null;
  welcomeAmount: number;
}) {
  const container = new ContainerBuilder().setAccentColor(ACCENT);

  const header = new SectionBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 🎉 歡迎新成員加入！\n<@${invitee.id}> ${pick(CHANNEL_TAGLINES)}`,
    ),
  );
  const avatarUrl = invitee.displayAvatarURL?.({ extension: "png", size: 256 });
  if (avatarUrl) {
    header.setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl));
  }
  container.addSectionComponents(header);

  const lines: string[] = [];
  if (inviter) lines.push(`🔗 邀請人：<@${inviter.id}>，記得回頭謝謝他 🙏`);
  if (welcomeAmount > 0) {
    lines.push(
      `${COIN_EMOJI} 入坑禮金 **+${welcomeAmount.toLocaleString()}** 已直接入帳`,
    );
  }
  if (lines.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join("\n")),
    );
  }

  container.addSeparatorComponents(new SeparatorBuilder());
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 不知道從哪開始？輸入 `/help`，玩法、賺幣、發財套路一次看懂 🚀",
    ),
  );
  return container;
}

function buildDmContainer({
  guild,
  member,
  invitee,
  inviter,
  welcomeAmount,
  stayPlan,
}: {
  guild: Guild;
  member?: GuildMember | null;
  invitee: User;
  inviter: User;
  welcomeAmount: number;
  stayPlan: boolean;
}) {
  const displayName = member?.displayName || invitee.username;
  const container = new ContainerBuilder().setAccentColor(ACCENT);

  const header = new SectionBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 🎉 歡迎加入 ${guild.name}！\n${pick(DM_GREETINGS).replace("{name}", displayName)}`,
    ),
  );
  const iconUrl = guild.iconURL?.({ extension: "png", size: 256 });
  if (iconUrl) {
    header.setThumbnailAccessory(new ThumbnailBuilder().setURL(iconUrl));
  }
  container.addSectionComponents(header);

  container.addSeparatorComponents(new SeparatorBuilder());
  const lines = [`🔗 把你拐進來的是 **${inviter.username}**（要謝謝他 😏）`];
  if (welcomeAmount > 0) {
    lines.push(
      `${COIN_EMOJI} 入坑禮金 **+${welcomeAmount.toLocaleString()}** 已經放進你口袋`,
    );
  }
  if (stayPlan) {
    const stay = inviteSystem.stay;
    lines.push(`-# 待滿 ${stay.firstDays} 天、其中 ${stay.firstActiveDays} 天有活動，再送你 ${stay.inviteeBonus.toLocaleString()} 和限定稱號。你們現在是同鄉，打 \`/鎮\` 看得到彼此`);
  }
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(lines.join("\n")),
  );

  container.addSeparatorComponents(new SeparatorBuilder());
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 在伺服器輸入 `/help`，馬上開始賺你的第一桶金 🚀",
    ),
  );
  return container;
}

function buildInviterDmContainer({
  guild,
  inviteeName,
  inviterReward,
  position,
  cappedByDaily,
  stayPlan,
}: {
  guild: Guild;
  inviteeName: string;
  inviterReward: number;
  position: number;
  cappedByDaily: boolean;
  stayPlan: boolean;
}) {
  const container = new ContainerBuilder().setAccentColor(ACCENT);

  const header = new SectionBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 🎊 邀請成功！\n你邀請的 **${inviteeName}** 剛剛加入了 ${guild.name}`,
    ),
  );
  const iconUrl = guild.iconURL?.({ extension: "png", size: 256 });
  if (iconUrl) {
    header.setThumbnailAccessory(new ThumbnailBuilder().setURL(iconUrl));
  }
  container.addSectionComponents(header);

  container.addSeparatorComponents(new SeparatorBuilder());
  const lines: string[] = [];
  if (stayPlan) {
    const stay = inviteSystem.stay;
    lines.push(
      `🏅 這是你邀請的第 **${position}** 位`,
      `${COIN_EMOJI} 朋友待滿 ${stay.firstDays} 天、其中 ${stay.firstActiveDays} 天有活動，你拿 **${stay.firstReward.toLocaleString()}**、限定稱號和 ${stay.color.days} 天的限定名字顏色`,
      `${COIN_EMOJI} 待滿 ${stay.secondDays} 天、其中 ${stay.secondActiveDays} 天有活動，你再拿 **${stay.secondReward.toLocaleString()}**`,
    );
  } else if (cappedByDaily || inviterReward <= 0) {
    lines.push("🪙 今日邀請獎勵已達上限，這位暫時沒有獎勵金");
    lines.push(`🏅 這是你邀請的第 **${position}** 位（仍計入邀請數）`);
  } else {
    lines.push(
      `${COIN_EMOJI} 你獲得邀請獎勵 **+${inviterReward.toLocaleString()}**`,
    );
    lines.push(`🏅 這是你邀請的第 **${position}** 位`);
  }
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(lines.join("\n")),
  );

  container.addSeparatorComponents(new SeparatorBuilder());
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      stayPlan
        ? "-# 找朋友一起聊天、玩遊戲，達標會自動入帳。用 `/邀請` 看進度"
        : cappedByDaily
        ? "-# 明天上限會重置，再揪人就有獎勵囉 ⏰"
        : "-# 邀請越多人，下一位的獎勵金越高 💰 用 `/邀請` 看你的戰績",
    ),
  );
  return container;
}

const sendWelcome = async (
  client: Client,
  {
    guild,
    member,
    invitee,
    inviter,
    welcomeAmount,
    inviterReward,
    activeCount,
    cappedByDaily,
    stayPlan,
  }: WelcomeInput,
) => {
  if (!welcomeSystem?.enabled) return;
  if (!guild || !invitee) return;
  const amount = Math.max(0, Math.floor(welcomeAmount || 0));
  const dmOn = welcomeSystem.dm !== false;

  const channelId = guildChannelId(guild.id, "welcome");
  if (channelId) {
    const channel =
      client.channels.cache.get(channelId) ||
      (await client.channels.fetch(channelId).catch(() => null));
    if (channel?.isTextBased?.()) {
      // isTextBased() 窄化後還含沒有 send 的 PartialGroupDMChannel
      const target = channel as SendableChannels;
      const mentions = [invitee.id];
      if (inviter) mentions.push(inviter.id);
      await target
        .send({
          components: [
            buildChannelContainer({ invitee, inviter, welcomeAmount: amount }),
          ],
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { users: mentions },
        })
        .catch((e) =>
          logger.warn(`[INVITE] welcome announce failed: ${e.message}`),
        );
    }
  }

  if (!dmOn) return;
  if (!inviter) return;

  // 私訊新成員
  const inviteeMasterOn = await notifyPrefs
    .isMasterEnabled(client, invitee.id, guild.id)
    .catch(() => true);
  if (inviteeMasterOn) {
    await invitee
      .send({
        components: [
          buildDmContainer({
            guild,
            member,
            invitee,
            inviter,
            welcomeAmount: amount,
            stayPlan: !!stayPlan,
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      })
      .catch(() => {});
  }

  // 私訊邀請人：入帳明細 + 目前第幾位
  const inviterMasterOn = await notifyPrefs
    .isMasterEnabled(client, inviter.id, guild.id)
    .catch(() => true);
  if (inviterMasterOn) {
    await inviter
      .send({
        components: [
          buildInviterDmContainer({
            guild,
            inviteeName: member?.displayName || invitee.username,
            inviterReward: Math.max(0, Math.floor(inviterReward || 0)),
            position: Math.max(0, Math.floor(activeCount || 0)) + 1,
            cappedByDaily: !!cappedByDaily,
            stayPlan: !!stayPlan,
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      })
      .catch(() => {});
  }
};

export = sendWelcome;
