// 取目前 state="buffing" 的世界事件，把 rewards.buffs 疊加成一個 buff map。
// 給 buffResolver 引用以套用到全服所有玩家。
// 設計：每分鐘 schedulerjs 會檢查 ends_at 過期事件並轉成 state="ended"，
// 所以這裡直接讀 DB 即可，沒有額外快取需求。

import type { Client } from "discord.js";
import { worldEvents } from "../../config";
import type { WorldEventDoc } from "../../types/db";

export interface WorldEventBuffEntry {
  event_id: string;
  ends_at: Date;
  buffs: Record<string, number>;
}

export const getActiveBuffs = async (client: Client): Promise<Record<string, number>> => {
  if (!worldEvents?.enabled) return {};
  if (!client?.worldEventsCollection) return {};
  const docs = await client.worldEventsCollection
    .find({ state: "buffing" })
    .toArray()
    .catch(() => [] as WorldEventDoc[]);
  const out: Record<string, number> = {};
  const now = Date.now();
  for (const d of docs) {
    if (d.ends_at && new Date(d.ends_at).getTime() < now) continue;
    const buffs = d.rewards?.buffs || {};
    for (const [k, v] of Object.entries(buffs)) {
      out[k] = (out[k] || 0) + (v || 0);
    }
  }
  return out;
};

// 純讀 cache 的同步版本。在 hot path（每次挖礦 / 釣魚 / 收成）使用。
// scheduler 每分鐘 refresh。
interface BuffCache {
  buffs: Record<string, number>;
  list: WorldEventBuffEntry[];
  at: number;
}
let _cache: BuffCache = { buffs: {}, list: [], at: 0 };

export const refreshCache = async (client: Client): Promise<BuffCache> => {
  const docs = client?.worldEventsCollection
    ? await client.worldEventsCollection
        .find({ state: "buffing" })
        .toArray()
        .catch(() => [] as WorldEventDoc[])
    : [];
  const out: Record<string, number> = {};
  const list: WorldEventBuffEntry[] = [];
  const now = Date.now();
  for (const d of docs) {
    if (d.ends_at && new Date(d.ends_at).getTime() < now) continue;
    const buffs = d.rewards?.buffs || {};
    for (const [k, v] of Object.entries(buffs)) {
      out[k] = (out[k] || 0) + (v || 0);
    }
    list.push({ event_id: d.event_id, ends_at: d.ends_at, buffs });
  }
  _cache = { buffs: out, list, at: Date.now() };
  return _cache;
};

export const getCachedBuffs = (): Record<string, number> => _cache.buffs;
export const getCachedList = (): WorldEventBuffEntry[] => _cache.list;

// 來源 → 對應的 world event buff key。整數百分比，0 = 無加成。
// 若想新增某 source 的世界事件加成，把 source 加進這個表。
const SOURCE_TO_KEY: Record<string, string> = {
  mining_sell: "ore_sell_price_pct",
  fish_sell: "fish_sell_price_pct",
  work: "work_income_pct",
  dungeon: "dungeon_coin_pct",
  // farm_harvest 不在此處乘，農場 service 已透過 farm_yield_pct 處理
};

export function getCoinMultiplierForSource(source: string): number {
  const key = SOURCE_TO_KEY[source];
  if (!key) return 1;
  const pct = _cache.buffs[key] || 0;
  return pct > 0 ? 1 + pct / 100 : 1;
}

export function getXpMultiplier(): number {
  const pct = _cache.buffs.xp_boost_pct || 0;
  return pct > 0 ? 1 + pct / 100 : 1;
}
