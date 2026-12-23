import type { Client, Guild, GuildMember, Role } from "discord.js";
import logger = require("../../utils/logger");

// 取得（或建立）某個 hex 對應的 guild role；以 ShopRoleCache 去重
export async function ensureColorRole(
  client: Client,
  { guild, hex, roleName }: { guild: Guild; hex: string; roleName: string },
): Promise<Role | null> {
  if (!client.shopRoleCacheCollection) return null;
  const guildId = guild.id;

  const cached = await client.shopRoleCacheCollection.findOne({ guildId, hex }).catch(() => null);

  if (cached?.roleId) {
    const existing = guild.roles.cache.get(cached.roleId);
    if (existing) return existing;
    // 快取存在但 role 已被刪 → 後面會重建並 upsert 覆蓋
  }

  const colorInt = parseInt(hex.replace("#", ""), 16);
  const role = await guild.roles
    .create({
      name: roleName,
      color: colorInt,
      reason: "Shop role color rental",
      mentionable: false,
      hoist: false,
    })
    .catch((e) => {
      logger.error(`create color role ${hex}: ${e}`);
      return null;
    });

  if (!role) return null;

  await client.shopRoleCacheCollection
    .updateOne(
      { guildId, hex },
      {
        $set: {
          guildId,
          hex,
          roleId: role.id,
          roleName,
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true },
    )
    .catch(() => {});

  return role;
}

export async function assignColorRole(
  client: Client,
  {
    guild,
    member,
    hex,
    roleName,
  }: { guild: Guild; member: GuildMember; hex: string; roleName: string },
): Promise<{ ok: true; role: Role } | { ok: false; error: string }> {
  const role = await ensureColorRole(client, { guild, hex, roleName });
  if (!role) return { ok: false, error: "建立顏色身份組失敗（檢查 bot 權限）" };
  await member.roles.add(role).catch((e) => {
    logger.error(`add color role: ${e}`);
  });
  return { ok: true, role };
}

export async function removeColorRole(
  client: Client,
  { guild, member, hex }: { guild: Guild; member: GuildMember; hex: string },
): Promise<void> {
  if (!client.shopRoleCacheCollection) return;
  const cached = await client.shopRoleCacheCollection
    .findOne({ guildId: guild.id, hex })
    .catch(() => null);
  if (!cached?.roleId) return;
  await member.roles.remove(cached.roleId).catch(() => {});
}
