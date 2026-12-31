// 週排行：挑戰最高分、護衛成功、劫商成功。週一結算上週並頒限時稱號。
import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { town } from "../../../config";
import * as gameTitleService from "../../gameTitles/gameTitleService";
import { weekKey } from "../roles";

export interface Entry {
  userId: string;
  value: number;
}

export const BOARDS = [
  { id: "challenge", titleId: "town_challenger", name: "🧗 挑戰最高分", unit: "分" },
  { id: "guard", titleId: "town_guard", name: "🛡️ 護衛成功", unit: "次" },
  { id: "raider", titleId: "town_raider", name: "🐯 劫商成功", unit: "次" },
] as const;

export type Standings = Record<(typeof BOARDS)[number]["id"], Entry[]>;

/** weeksAgo = 0 是本週 */
function weekRange(weeksAgo: number) {
  const start = DateTime.now().setZone(town.timezone).startOf("week").minus({ weeks: weeksAgo });
  return { from: start.toJSDate(), to: start.plus({ weeks: 1 }).toJSDate(), week: weekKey(start.toMillis()) };
}

const sorted = (scores: Map<string, number>): Entry[] =>
  [...scores]
    .filter(([, value]) => value > 0)
    .map(([userId, value]) => ({ userId, value }))
    .sort((a, b) => b.value - a.value);

export async function standings(client: Client, guildId: string, weeksAgo = 0): Promise<Standings> {
  const { from, to, week } = weekRange(weeksAgo);
  const [profiles, caravans] = await Promise.all([
    client.townProfilesCollection
      .find({ guildId, $or: [{ "challenge.week": week }, { "challenge_last.week": week }] })
      .toArray(),
    client.caravansCollection.find({ guildId, status: "done", settled_at: { $gte: from, $lt: to } }).toArray(),
  ]);
  const challenge = new Map<string, number>();
  for (const p of profiles) {
    const best = p.challenge?.week === week ? p.challenge.best : p.challenge_last?.best;
    challenge.set(p.userId, best || 0);
  }
  const guard = new Map<string, number>();
  const raider = new Map<string, number>();
  for (const caravan of caravans) {
    const map = caravan.raided ? raider : guard;
    for (const { userId } of caravan.raided ? caravan.raiders : caravan.escorts) {
      map.set(userId, (map.get(userId) || 0) + 1);
    }
  }
  return { challenge: sorted(challenge), guard: sorted(guard), raider: sorted(raider) };
}

export const winners = (entries: Entry[]) => entries.filter((e) => e.value === entries[0].value);

/** 頒上週的稱號（同分並列），回傳給公告用 */
export async function awardLastWeek(client: Client, guildId: string) {
  const result = await standings(client, guildId, 1);
  const expiresAt = Date.now() + town.ranks.titleDays * 86400000;
  const awarded: { board: (typeof BOARDS)[number]; winners: Entry[] }[] = [];
  for (const board of BOARDS) {
    const top = winners(result[board.id]);
    for (const { userId } of top) {
      await gameTitleService.grant(client, {
        userId,
        guildId,
        titleId: board.titleId,
        announce: false,
        expiresAt,
        source: "town_weekly",
      });
    }
    if (top.length) awarded.push({ board, winners: top });
  }
  return awarded;
}
