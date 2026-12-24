// 暗面身分：每週選一次，只在那一週有效。沒選的人照原本規則。
import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { town } from "../../config";
import type { TownRole } from "../../types/db";
import * as apService from "./apService";

export const ROLES: Record<TownRole, { name: string; emoji: string; can: string; cost: string }> = {
  thief: {
    name: "盜賊",
    emoji: "🥷",
    can: "可以偷竊，只有盜賊能劫商隊",
    cost: town.roles.thiefCanEscort ? "偷竊失手一樣會被通緝" : "偷竊失手會被通緝，也不能當護衛",
  },
  constable: { name: "捕快", emoji: "👮", can: "每天追捕次數較多，追捕獎金和護衛酬勞有加成", cost: "這週不能偷竊" },
  civilian: { name: "良民", emoji: "🙂", can: "被偷成功率降低", cost: "這週不能偷竊，追捕與護衛沒有加成" },
};

export const weekKey = (at: Date | number = Date.now()) =>
  DateTime.fromMillis(Number(at)).setZone(town.timezone).toFormat("kkkk-'W'WW");
export const currentWeek = () => weekKey();

export async function getRole(client: Client, userId: string, guildId: string): Promise<TownRole | null> {
  const profile = await client.townProfilesCollection?.findOne({ userId, guildId });
  return profile?.role && profile.role_week === currentWeek() ? profile.role : null;
}

/** 每週只能選一次；回傳 false 代表這週已經選過 */
export async function chooseRole(client: Client, userId: string, guildId: string, role: TownRole): Promise<boolean> {
  await apService.getOrCreateTownProfile(client, userId, guildId);
  const week = currentWeek();
  const res = await client.townProfilesCollection.updateOne(
    { userId, guildId, role_week: { $ne: week } },
    { $set: { role, role_week: week, updatedAt: new Date() } },
  );
  return res.modifiedCount > 0;
}
