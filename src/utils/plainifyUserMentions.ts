import type { Client, Guild } from "discord.js";

// 把字串中的 `<@userId>` / `<@!userId>` 換成 guild member 的 displayName，
// 避免排行榜、戰報、結算等 Top N 列表把上榜玩家通通 ping 進私人房間。
// channel mention（<#...>）、role mention（<@&...>）一律不動。
export function plainifyUserMentions(
  guild: Guild | null | undefined,
  text: string
): string {
  if (typeof text !== "string") return text;
  return text.replace(/<@!?(\d+)>/g, (_, userId: string) => {
    const member = guild?.members?.cache.get(userId);
    if (member) return member.displayName;
    const user = guild?.client?.users?.cache.get(userId);
    if (user) return user.username;
    return "未知玩家";
  });
}

export function resolveGuild(
  clientOrGuild: Client | Guild | null | undefined,
  guildId?: string
): Guild | null {
  if (!clientOrGuild) return null;
  if ("members" in clientOrGuild && clientOrGuild.members) return clientOrGuild;
  if ("guilds" in clientOrGuild && guildId) {
    return clientOrGuild.guilds.cache.get(guildId) || null;
  }
  return null;
}
