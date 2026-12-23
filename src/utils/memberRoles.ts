import type { APIInteractionGuildMember, Guild, GuildMember } from "discord.js";

// 指令層一路傳下來的 interaction.member 有兩種形狀：快取命中時是 GuildMember
// （roles 為 GuildMemberRoleManager，帶 cache），未命中時是 APIInteractionGuildMember
// （roles 只是 string[]）。全專案的身分組判定原本都寫 `member?.roles?.cache?.has(id)`，
// 對後者會在 .cache 取到 undefined 而自然回落成「沒有這個身分組」——這裡把那個
// 回落寫明白，型別上才不用假裝 string[] 有 cache。
export type MemberLike = GuildMember | APIInteractionGuildMember | null | undefined;

/** member 帶不帶得動身分組快取。false = null、或只有 roles: string[] 的 API 形狀 */
export function hasRoleCache(member: MemberLike): boolean {
  const roles = member?.roles;
  return !!roles && !Array.isArray(roles);
}

export function hasRole(member: MemberLike, roleId: string | null | undefined): boolean {
  if (!roleId) return false;
  const roles = member?.roles;
  if (!roles || Array.isArray(roles)) return false;
  return roles.cache.has(roleId);
}

/**
 * 伺服器內顯示名稱。快取命中時 member 是 GuildMember（有 displayName），未命中時是
 * APIInteractionGuildMember（沒有這個欄位），後者回落到呼叫端給的 fallback
 * （通常是 user.username）——與型別化之前的 `member?.displayName || username` 同行為。
 */
export function displayNameOf(member: MemberLike, fallback: string): string {
  if (member && "displayName" in member && member.displayName) {
    return member.displayName;
  }
  return fallback;
}

/**
 * 身分組的增刪一定要真的 GuildMember（APIInteractionGuildMember 的 roles 只是
 * string[]，沒有 add / remove）。快取沒命中時補抓一次，抓不到才回 null。
 */
export async function fetchGuildMember(
  guild: Guild,
  member: MemberLike,
  userId: string,
): Promise<GuildMember | null> {
  if (member && !Array.isArray(member.roles)) return member as GuildMember;
  return guild.members.fetch(userId).catch(() => null);
}
