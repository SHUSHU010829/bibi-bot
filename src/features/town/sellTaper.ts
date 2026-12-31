// 同一物品一週賣給系統太多就打折（賣給玩家不受限）。全體開放後才生效。
import type { Client } from "discord.js";
import { town } from "../../config";
import { isTownLive } from "./access";
import * as apService from "./apService";
import { currentWeek } from "./roles";

/** 本週已經賣了 before 的情況下，再賣 gross 實際拿多少 */
export function taperedAmount(before: number, gross: number): number {
  const { bandCoins, stepPct, minFactor } = town.sellTaper;
  let pos = before;
  let left = gross;
  let total = 0;
  while (left > 0) {
    const band = Math.floor(pos / bandCoins);
    const factor = Math.max(minFactor, 1 - stepPct * band);
    const take = factor <= minFactor ? left : Math.min(left, (band + 1) * bandCoins - pos);
    total += take * factor;
    pos += take;
    left -= take;
  }
  return Math.floor(total);
}

const note = (gross: number, total: number) =>
  total < gross ? `-# 這項物品本週賣太多，收購價打折：${gross.toLocaleString()} → ${total.toLocaleString()}` : "";

export interface TaperQuote {
  total: number;
  note: string;
}

/** 只算不記，給確認畫面用 */
export async function quoteSellTaper(
  client: Client,
  userId: string,
  guildId: string,
  key: string,
  gross: number,
): Promise<TaperQuote> {
  if (!isTownLive()) return { total: gross, note: "" };
  const profile = await client.townProfilesCollection.findOne({ userId, guildId });
  const before = profile?.sold_week === currentWeek() ? profile.sold?.[key] || 0 : 0;
  const total = taperedAmount(before, gross);
  return { total, note: note(gross, total) };
}

/** 記下這次賣的量並回傳實收金額；累加是原子的，連點不會都用到同一個折數 */
export async function applySellTaper(
  client: Client,
  userId: string,
  guildId: string,
  key: string,
  gross: number,
): Promise<TaperQuote> {
  if (!isTownLive()) return { total: gross, note: "" };
  await apService.getOrCreateTownProfile(client, userId, guildId);
  const week = currentWeek();
  const doc = await client.townProfilesCollection.findOneAndUpdate(
    { userId, guildId },
    [
      { $set: { sold: { $cond: [{ $eq: ["$sold_week", week] }, { $ifNull: ["$sold", {}] }, { $literal: {} }] }, sold_week: week } },
      { $set: { [`sold.${key}`]: { $add: [{ $ifNull: [`$sold.${key}`, 0] }, gross] } } },
    ],
    { returnDocument: "after" },
  );
  const total = taperedAmount((doc?.sold?.[key] ?? gross) - gross, gross);
  return { total, note: note(gross, total) };
}
