import "colors";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { fields } from "../../types/mongo";
import type { UserPortfolioDoc } from "../../types/db";

async function getPosition(
  client: Client,
  userId: string,
  guildId: string,
  symbol: string,
): Promise<WithId<UserPortfolioDoc> | null> {
  if (!client.userPortfolioCollection) return null;
  return client.userPortfolioCollection.findOne({ userId, guildId, symbol });
}

async function getAllPositions(
  client: Client,
  userId: string,
  guildId: string,
): Promise<WithId<UserPortfolioDoc>[]> {
  if (!client.userPortfolioCollection) return [];
  return client.userPortfolioCollection
    .find({ userId, guildId, shares: { $gt: 0 } })
    .toArray();
}

// 加權平均：(oldShares * oldAvg + newShares * price) / (oldShares + newShares)
function calcNewAvgCost(oldShares: number, oldAvg: number, addShares: number, price: number): number {
  if (addShares <= 0) return oldAvg;
  const totalShares = oldShares + addShares;
  if (totalShares <= 0) return 0;
  return (oldShares * oldAvg + addShares * price) / totalShares;
}

/** 持倉變動後的股數與均價。 */
export interface PositionSnapshot {
  shares: number;
  avgCost: number;
}

async function addPosition(
  client: Client,
  userId: string,
  guildId: string,
  symbol: string,
  addShares: number,
  price: number,
): Promise<PositionSnapshot | null> {
  if (!client.userPortfolioCollection) return null;
  const existing = await getPosition(client, userId, guildId, symbol);
  const oldShares = existing?.shares || 0;
  const oldAvg = existing?.avgCost || 0;
  const newShares = oldShares + addShares;
  const newAvg = calcNewAvgCost(oldShares, oldAvg, addShares, price);

  await client.userPortfolioCollection.updateOne(
    { userId, guildId, symbol },
    {
      $set: fields<UserPortfolioDoc>({
        shares: newShares,
        avgCost: newAvg,
        updatedAt: new Date(),
      }),
      $setOnInsert: fields<UserPortfolioDoc>({
        userId,
        guildId,
        symbol,
        createdAt: new Date(),
      }),
    },
    { upsert: true },
  );
  return { shares: newShares, avgCost: newAvg };
}

async function reducePosition(
  client: Client,
  userId: string,
  guildId: string,
  symbol: string,
  removeShares: number,
): Promise<PositionSnapshot | null> {
  if (!client.userPortfolioCollection) return null;
  const existing = await getPosition(client, userId, guildId, symbol);
  if (!existing || existing.shares < removeShares) return null;
  const remaining = existing.shares - removeShares;
  if (remaining <= 0) {
    await client.userPortfolioCollection.deleteOne({ userId, guildId, symbol });
    return { shares: 0, avgCost: existing.avgCost };
  }
  await client.userPortfolioCollection.updateOne(
    { userId, guildId, symbol },
    { $set: fields<UserPortfolioDoc>({ shares: remaining, updatedAt: new Date() }) },
  );
  return { shares: remaining, avgCost: existing.avgCost };
}

export { getPosition, getAllPositions, calcNewAvgCost, addPosition, reducePosition };
