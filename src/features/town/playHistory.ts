// 玩家上次遊玩的時間。「有玩」指挖礦、釣魚、地下城或打工，新舊玩法都算；
// 農場和魔王只用來判斷最近有沒有在玩。聊天和賭場不算。
import type { Client } from "discord.js";

export const DAY_MS = 86400000;

const ACTIVE_SOURCES = ["work", "farm_plant", "farm_harvest", "farm_sell", "boss_loot", "boss_participation"];

/** 以前有沒有玩過（累計次數，不受紀錄保存期限影響） */
export async function hasPlayed(client: Client, userId: string, guildId: string): Promise<boolean> {
  const [mining, work] = await Promise.all([
    client.miningProfilesCollection.findOne(
      { userId, guildId },
      { projection: { mine_count_total: 1, fish_count_total: 1, dungeon_count: 1 } },
    ),
    client.workProfilesCollection.findOne({ userId, guildId }, { projection: { work_count_total: 1 } }),
  ]);
  return [mining?.mine_count_total, mining?.fish_count_total, mining?.dungeon_count, work?.work_count_total].some(
    (n) => (n || 0) > 0,
  );
}

/** since 之後的遊玩時間（epoch ms，由早到晚）。金幣流水與地下城的紀錄只保存 30 天。 */
export async function playsSince(client: Client, userId: string, guildId: string, since: number): Promise<number[]> {
  const from = new Date(since);
  const [mining, work, trips, runs, relays, mines, fishes, coins] = await Promise.all([
    client.miningProfilesCollection.findOne({ userId, guildId }, { projection: { mine_cooldown_at: 1, fish_cooldown_at: 1 } }),
    client.workProfilesCollection.findOne({ userId, guildId }, { projection: { work_cooldown_at: 1 } }),
    client.sortieTripsCollection
      .find({ userId, guildId, created_at: { $gte: from } }, { projection: { created_at: 1 } })
      .toArray(),
    client.dungeonRunsCollection
      .find({ user_id: userId, guild_id: guildId, ended_at: { $gte: from } }, { projection: { ended_at: 1 } })
      .toArray(),
    client.expeditionsCollection
      .find({ guildId, "legs.userId": userId, last_leg_at: { $gte: from } }, { projection: { last_leg_at: 1 } })
      .toArray(),
    client.mineLogsCollection.find({ user_id: userId, guild_id: guildId, ts: { $gte: from } }, { projection: { ts: 1 } }).toArray(),
    client.fishLogsCollection.find({ user_id: userId, guild_id: guildId, ts: { $gte: from } }, { projection: { ts: 1 } }).toArray(),
    client.coinTransactionsCollection
      .find({ userId, guildId, source: { $in: ACTIVE_SOURCES }, createdAt: { $gte: from } }, { projection: { createdAt: 1 } })
      .toArray(),
  ]);
  return [
    mining?.mine_cooldown_at,
    mining?.fish_cooldown_at,
    work?.work_cooldown_at,
    ...trips.map((t) => t.created_at.getTime()),
    ...runs.map((r) => r.ended_at.getTime()),
    ...[...mines, ...fishes].map((l) => l.ts.getTime()),
    ...coins.map((t) => t.createdAt.getTime()),
    ...relays.map((e) => e.last_leg_at?.getTime()),
  ]
    .filter((at): at is number => !!at && at >= since)
    .sort((a, b) => a - b);
}

export const playedWithin = async (client: Client, userId: string, guildId: string, days: number): Promise<boolean> =>
  (await playsSince(client, userId, guildId, Date.now() - days * DAY_MS)).length > 0;

/** 第一次打開挖礦或打工功能的時間；很早期的檔案沒有記，回傳 null */
export async function profileSince(client: Client, userId: string, guildId: string): Promise<number | null> {
  const docs = await Promise.all([
    client.miningProfilesCollection.findOne({ userId, guildId }, { projection: { createdAt: 1 } }),
    client.workProfilesCollection.findOne({ userId, guildId }, { projection: { createdAt: 1 } }),
  ]);
  const existing = docs.filter((doc) => doc !== null);
  if (!existing.length || existing.some((doc) => !doc.createdAt)) return null;
  return Math.min(...existing.map((doc) => doc.createdAt!.getTime()));
}
