import type { Client } from "discord.js";

import { fishing, mining } from "../../config";

/** 這裡只列用得到的欄位；collection 在開鎮前是空的，查出來就是空陣列。 */
export interface TripRow {
  userId: string;
  location: string;
  option?: string;
  segment?: number;
  outcome: string | null;
  haul?: { items?: Record<string, number>; coins?: Record<string, number> };
}

export interface ExpeditionRow {
  theme: string;
  depth: number;
  legs?: { userId: string; won: boolean }[];
}

export interface TripGroup {
  location: string;
  option: string;
  trips: number;
  players: number;
  /** 各結局的趟數：stop / done / fail / expired */
  outcomes: Record<string, number>;
  avgSegments: number;
  /** 平均每趟牌價：礦與魚照原價＋出勤直接給的逼幣。不是實際入帳：
   *  背包滿了折價賣掉的仍以原價計，公會加成沒算進去。用來比較地點，不用來算發幣。 */
  avgValue: number;
  /** 沒有原價可換算的物品總數，牌價沒有算進去 */
  unpricedItems: number;
}

export interface ThemeGroup {
  theme: string;
  runs: number;
  players: number;
  avgDepth: number;
  legs: number;
  legWinRate: number;
  shareOfRuns: number;
}

const PRICE_TABLES: Record<string, Record<string, { price?: number }>> = {
  backpack: mining.ores,
  fish_bag: fishing.fish,
};

function unitPrice(path: string): number | null {
  const [bag, key] = path.split(".");
  return PRICE_TABLES[bag]?.[key]?.price ?? null;
}

export function summarizeTrips(rows: TripRow[]): TripGroup[] {
  const groups = new Map<string, { rows: TripRow[]; players: Set<string> }>();
  for (const row of rows) {
    const key = `${row.location}|${row.option || ""}`;
    const group = groups.get(key) ?? { rows: [], players: new Set() };
    group.rows.push(row);
    group.players.add(row.userId);
    groups.set(key, group);
  }

  return [...groups.values()]
    .map(({ rows: trips, players }) => {
      const outcomes: Record<string, number> = {};
      let segments = 0;
      let value = 0;
      let unpricedItems = 0;
      for (const trip of trips) {
        const outcome = trip.outcome ?? "unknown";
        outcomes[outcome] = (outcomes[outcome] || 0) + 1;
        segments += trip.segment || 0;
        for (const coins of Object.values(trip.haul?.coins || {})) value += coins;
        for (const [path, qty] of Object.entries(trip.haul?.items || {})) {
          const price = unitPrice(path);
          if (price === null) unpricedItems += qty;
          else value += price * qty;
        }
      }
      return {
        location: trips[0].location,
        option: trips[0].option || "",
        trips: trips.length,
        players: players.size,
        outcomes,
        avgSegments: segments / trips.length,
        avgValue: Math.round(value / trips.length),
        unpricedItems,
      };
    })
    .sort((a, b) => b.trips - a.trips);
}

/** 沒人出發就過期的團也會被結算（legs 是空的），不能算進場次與占比。 */
export function summarizeExpeditions(allRows: ExpeditionRow[]): { themes: ThemeGroup[]; emptyGroups: number } {
  const rows = allRows.filter((r) => r.legs?.length);
  const themes = new Map<string, ExpeditionRow[]>();
  for (const row of rows) themes.set(row.theme, [...(themes.get(row.theme) || []), row]);

  const summary = [...themes.entries()]
    .map(([theme, runs]) => {
      const legs = runs.flatMap((r) => r.legs || []);
      return {
        theme,
        runs: runs.length,
        players: new Set(legs.map((l) => l.userId)).size,
        avgDepth: runs.reduce((s, r) => s + r.depth, 0) / runs.length,
        legs: legs.length,
        legWinRate: legs.filter((l) => l.won).length / legs.length,
        shareOfRuns: runs.length / rows.length,
      };
    })
    .sort((a, b) => b.runs - a.runs);
  return { themes: summary, emptyGroups: allRows.length - rows.length };
}

export async function collectTownMetrics(client: Client, guildId: string, from: Date, to: Date) {
  const settled = { guildId, settled_at: { $gte: from, $lte: to } };
  const [trips, expeditions, jobs] = await Promise.all([
    client.database
      .collection("SortieTrips")
      .find<TripRow>(settled, {
        projection: {
          _id: 0, userId: 1, location: 1, option: 1, segment: 1, outcome: 1,
          "haul.items": 1, "haul.coins": 1,
        },
      })
      .toArray(),
    client.database
      .collection("Expeditions")
      .find<ExpeditionRow>(settled, {
        projection: { _id: 0, theme: 1, depth: 1, "legs.userId": 1, "legs.won": 1 },
      })
      .toArray(),
    client.database
      .collection("TownProfiles")
      .aggregate<{ _id: string | null; players: number }>([
        { $match: { guildId } },
        { $group: { _id: { $ifNull: ["$job", null] }, players: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  return {
    tripPlayers: new Set(trips.map((t) => t.userId)).size,
    trips: summarizeTrips(trips),
    expeditions: summarizeExpeditions(expeditions),
    jobs: jobs.map((j) => ({ job: j._id ?? "none", players: j.players })),
  };
}
