import type { GuildMember, Message, VoiceBasedChannel } from "discord.js";

export interface MessageXpConfig {
  minCharacters?: number;
  blacklistChannelIds?: string[];
  whitelistChannelIds?: string[];
}

export interface VoiceXpConfig {
  blacklistChannelIds?: string[];
  afkChannelIds?: string[];
  ignoreAfkChannel?: boolean;
  minPeopleInChannel?: number;
  ignoreMutedDeafened?: boolean;
}

const MIN_CHAR_DEFAULT = 4;

// Discord 自訂表情符號：<:name:id> 或 <a:name:id>
const DISCORD_CUSTOM_EMOJI_REGEX = /<a?:\w+:\d+>/g;
// URL：含 scheme（http/https/ftp 等）或裸網域（example.com/path）
const URL_REGEX = /(?:https?:\/\/|ftp:\/\/|www\.)\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?/gi;

export const isMessageXpEligible = (
  message: Message,
  config: MessageXpConfig
): boolean => {
  if (message.author.bot) return false;
  if (!message.guild) return false;
  if (message.system) return false;

  const content = (message.content || "").trim();
  const minChars = config.minCharacters ?? MIN_CHAR_DEFAULT;
  if (content.length < minChars) return false;

  const stripped = content
    .replace(URL_REGEX, "")
    .replace(DISCORD_CUSTOM_EMOJI_REGEX, "")
    .replace(/[\p{Emoji}\s\p{P}]/gu, "");
  if (stripped.length < minChars) return false;

  if (/^[!?/.][\w]*$/.test(content) && content.length < 6) return false;

  if (config.blacklistChannelIds?.includes(message.channelId)) return false;

  const whitelist = config.whitelistChannelIds;
  if (whitelist && whitelist.length > 0 && !whitelist.includes(message.channelId)) {
    return false;
  }

  return true;
};

export const isVoiceXpEligible = (
  member: GuildMember | null | undefined,
  channel: VoiceBasedChannel | null | undefined,
  config: VoiceXpConfig
): boolean => {
  if (!member || !channel) return false;
  if (member.user.bot) return false;
  if (config.blacklistChannelIds?.includes(channel.id)) return false;
  if (config.afkChannelIds?.includes(channel.id)) return false;
  if (config.ignoreAfkChannel && channel.guild.afkChannelId === channel.id) return false;

  const humanCount = channel.members.filter((m) => !m.user.bot).size;
  if (humanCount < (config.minPeopleInChannel ?? 2)) return false;

  if (config.ignoreMutedDeafened) {
    const vs = member.voice;
    if (vs.selfMute || vs.selfDeaf || vs.serverMute || vs.serverDeaf) return false;
  }

  return true;
};

const recentMessages = new Map<string, string[]>();

const similarity = (a: string, b: string): number => {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const bigrams = (s: string): string[] => {
    const arr: string[] = [];
    for (let i = 0; i < s.length - 1; i++) arr.push(s.slice(i, i + 2));
    return arr;
  };
  const ba = bigrams(a);
  const bb = bigrams(b);
  if (ba.length === 0 || bb.length === 0) return 0;
  const setB = new Map<string, number>();
  bb.forEach((g) => setB.set(g, (setB.get(g) || 0) + 1));
  let inter = 0;
  for (const g of ba) {
    const left = setB.get(g) ?? 0;
    if (left > 0) {
      inter += 1;
      setB.set(g, left - 1);
    }
  }
  return (2 * inter) / (ba.length + bb.length);
};

export const isMessageRepetitive = (
  userId: string,
  content: string
): boolean => {
  const list = recentMessages.get(userId) || [];
  for (const prev of list) {
    if (similarity(prev, content) > 0.8) return true;
  }
  list.unshift(content);
  if (list.length > 3) list.pop();
  recentMessages.set(userId, list);
  return false;
};

