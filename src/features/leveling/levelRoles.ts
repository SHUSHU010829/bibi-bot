import "colors";
import type { Client, GuildMember } from "discord.js";
import { levelSystem } from "../../config";
import type { MemberLike } from "../../utils/memberRoles";

interface LevelRoleMapping {
  level: number;
  roleId: string;
}

/**
 * 拿某 guild 的等級 role 對應表。
 * 優先從 DB (LevelRoles collection) 讀；DB 沒有就 fallback 到 config.json levelSystem.levelRoles。
 */
async function getMappingForGuild(
  client: Client,
  guildId: string,
): Promise<LevelRoleMapping[]> {
  let mapping: LevelRoleMapping[] = [];
  try {
    if (client.levelRolesCollection) {
      const docs = await client.levelRolesCollection.find({ guildId }).toArray();
      mapping = docs
        .filter((d) => d.roleId && d.level != null)
        .map((d) => ({ level: d.level, roleId: d.roleId }));
    }
  } catch (e) {
    console.log(`[WARNING] levelRoles DB read: ${(e as Error).message}`.yellow);
  }

  if (mapping.length === 0) {
    const fromConfig = (levelSystem?.levelRoles || []) as LevelRoleMapping[];
    mapping = fromConfig.filter((m) => m.roleId && m.level != null);
  }

  return mapping;
}

/**
 * 根據 newLevel 同步 member 的等級身分組。
 * 規則：給「目前等級可拿到的最高那個 role」，移除其他等級 role。
 */
async function syncLevelRoles(
  client: Client,
  member: MemberLike,
  newLevel: number,
): Promise<void> {
  // APIInteractionGuildMember 沒有 guild，也沒有可操作的 roles manager，
  // 這個 guard 同時擋掉 null 與那一種形狀。
  if (!(member as GuildMember)?.guild) return;
  const gm = member as GuildMember;

  const mapping = await getMappingForGuild(client, gm.guild.id);
  if (mapping.length === 0) return;

  const me = gm.guild.members.me;
  if (!me?.permissions?.has?.("ManageRoles")) {
    console.log(`[WARNING] levelRoles: bot 沒有 ManageRoles 權限，跳過`.yellow);
    return;
  }

  const eligible = mapping
    .filter((m) => newLevel >= m.level)
    .sort((a, b) => b.level - a.level);

  const targetRoleId = eligible[0]?.roleId || null;
  const allLevelRoleIds = mapping.map((m) => m.roleId);

  for (const rid of allLevelRoleIds) {
    if (rid === targetRoleId) continue;
    if (gm.roles.cache.has(rid)) {
      await gm.roles.remove(rid).catch((e) => {
        console.log(`[WARNING] levelRoles remove ${rid}: ${e.message}`.yellow);
      });
    }
  }

  if (targetRoleId && !gm.roles.cache.has(targetRoleId)) {
    await gm.roles.add(targetRoleId).catch((e) => {
      console.log(`[WARNING] levelRoles add ${targetRoleId}: ${e.message}`.yellow);
    });
  }
}

// 保留既有的 export 形狀：主體是 syncLevelRoles，getMappingForGuild 掛在它上面。
export = Object.assign(syncLevelRoles, { getMappingForGuild });
