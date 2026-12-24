// 行動力補給的發放（贊助通行證、活動兌換、搬遷補償）。
import type { Client } from "discord.js";
import * as apService from "./apService";

export async function grantSupplies(client: Client, userId: string, guildId: string, qty: number): Promise<void> {
  await apService.getOrCreateTownProfile(client, userId, guildId);
  await client.townProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: { supply_count: qty, rev: 1 }, $set: { updatedAt: new Date() } },
  );
}
