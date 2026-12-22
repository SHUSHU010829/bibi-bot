import type { Client } from "discord.js";
import { getOrCreate, backpackCapacity, backpackUsed } from "../mining/miningProfile";
import { mining } from "../../config";
import type { BarterItemType, MiningProfile } from "../../types/db";

function bagPath(type: string, key: string): string | null {
  if (type === "ore") return `backpack.${key}`;
  if (type === "crop") return `veggie_bag.${key}`;
  if (type === "fish") return `fish_bag.${key}`;
  return null;
}

export function readQty(
  profile: Pick<MiningProfile, "backpack" | "veggie_bag" | "fish_bag"> | null | undefined,
  type: string,
  key: string,
): number {
  if (!profile) return 0;
  if (type === "ore") return profile.backpack?.[key] || 0;
  if (type === "crop") return (profile.veggie_bag as Record<string, number>)?.[key] || 0;
  if (type === "fish") return (profile.fish_bag as Record<string, number>)?.[key] || 0;
  return 0;
}

export async function deduct(
  client: Client,
  userId: string,
  guildId: string,
  type: string,
  key: string,
  qty: number,
): Promise<boolean> {
  const path = bagPath(type, key);
  if (!path) return false;
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: { [path]: -qty }, $set: { updatedAt: new Date() } },
  );
  return true;
}

export async function add(
  client: Client,
  userId: string,
  guildId: string,
  type: string,
  key: string,
  qty: number,
): Promise<boolean> {
  const path = bagPath(type, key);
  if (!path) return false;
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: { [path]: qty },
      $setOnInsert: { userId, guildId, createdAt: new Date() },
      $set: { updatedAt: new Date() },
    },
    { upsert: true },
  );
  return true;
}

// 接受者收到物品時的容量檢查（目前只有礦石有 slot 上限，作物 / 魚為 map 無上限）。
export async function canReceive(
  client: Client,
  userId: string,
  guildId: string,
  type: BarterItemType | string,
  qty: number,
): Promise<{ ok: true } | { ok: false; cap: number; used: number }> {
  if (type !== "ore") return { ok: true };
  const profile = await getOrCreate(client, userId, guildId);
  const cap = backpackCapacity(profile, mining);
  const used = backpackUsed(profile);
  if (used + qty > cap) return { ok: false as const, cap, used };
  return { ok: true as const };
}
