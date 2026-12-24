// 開鎮搬遷：舊制道具折抵、幫玩家領掉舊任務、發元老稱號。由 scripts/townMigrate 執行一次。
import type { Client } from "discord.js";
import { donation, questSystem, town } from "../../config";
import grantCoins = require("../economy/grantCoins");
import { periodKey } from "../quests/questService";
import { getItem } from "../shop/catalog";
import * as gameTitleService from "../gameTitles/gameTitleService";
import { getOrCreateTownProfile } from "./apService";
import { grantSupplies } from "./supplies";

const POTIONS = [
  ["stamina_potion_count", "mining_stamina_potion"],
  ["stamina_potion_medium_count", "mining_stamina_potion_medium"],
  ["stamina_potion_large_count", "mining_stamina_potion_large"],
] as const;

export interface MigrationPlan {
  userId: string;
  guildId: string;
  tickets: number;
  potions: Record<string, number>;
  passes: number;
  paidPasses: number;
  refundCoins: number;
  supplies: number;
  quests: { questId: string; period: string; source: string; coins: number }[];
  milestones: { id: string; period: string; count: number; coins: number }[];
}

const ticketCoins = (tickets = 0) => tickets * town.retired.cdTicketRefund;

export function planItems(counts: Record<string, number | undefined>, boughtPasses: number) {
  const tickets = counts.cd_ticket_count || 0;
  const potions: Record<string, number> = {};
  let refundCoins = ticketCoins(tickets);
  for (const [field, itemId] of POTIONS) {
    potions[field] = counts[field] || 0;
    refundCoins += potions[field] * (getItem(itemId)?.price || 0);
  }
  const passes = counts.batch_pass_count || 0;
  const paidPasses = Math.min(passes, boughtPasses);
  const supplies = paidPasses * town.retired.donationPassSupplies + (passes - paidPasses) * town.retired.freePassSupplies;
  return { tickets, potions, passes, paidPasses, refundCoins, supplies };
}

async function boughtPasses(client: Client, userId: string, guildId: string) {
  const skus = donation.skus as Record<string, { item: string; qty: number } | undefined>;
  const records = await client.donationRecordsCollection.find({ userId, guildId, skuId: { $ne: null } }).toArray();
  return records.reduce((sum, r) => {
    const sku = skus[r.skuId as string];
    return sku?.item === "batch_pass" ? sum + sku.qty : sum;
  }, 0);
}

/** 本期已完成未領的舊任務，加上領完後會達成的里程碑 */
async function pendingQuests(client: Client, userId: string, guildId: string) {
  const quests: MigrationPlan["quests"] = [];
  const milestones: MigrationPlan["milestones"] = [];
  for (const tier of ["daily", "weekly"] as const) {
    const defs = questSystem?.[tier] || [];
    const period = periodKey(tier);
    const docs = await client.questProgressCollection
      .find({ userId, guildId, period, questId: { $in: defs.map((q) => q.id) } })
      .toArray();
    let claimed = docs.filter((d) => d.claimed).length;
    for (const doc of docs) {
      if (!doc.completed || doc.claimed) continue;
      const def = defs.find((q) => q.id === doc.questId) as { reward?: number; rewardItems?: Record<string, number> };
      quests.push({
        questId: doc.questId,
        period,
        source: `quest_${tier}`,
        coins: (def.reward || 0) + ticketCoins(def.rewardItems?.cd_ticket),
      });
      claimed += 1;
    }
    for (const ms of (questSystem?.milestones?.[tier] || []) as { id: string; count: number; rewardItems?: Record<string, number> }[]) {
      if (claimed < ms.count) continue;
      const done = await client.questProgressCollection.findOne({ userId, guildId, period, questId: ms.id, claimed: true });
      if (!done) milestones.push({ id: ms.id, period, count: ms.count, coins: ticketCoins(ms.rewardItems?.cd_ticket) });
    }
  }
  return { quests, milestones };
}

export async function listPlayers(client: Client) {
  const pick = { projection: { userId: 1, guildId: 1 } };
  const docs = await Promise.all([
    client.miningProfilesCollection.find({}, pick).toArray(),
    client.questProgressCollection.find({ completed: true, claimed: { $ne: true } }, pick).toArray(),
  ]);
  const players = new Map(docs.flat().map((d) => [`${d.guildId}:${d.userId}`, { userId: d.userId, guildId: d.guildId }]));
  return [...players.values()];
}

export async function planFor(client: Client, userId: string, guildId: string): Promise<MigrationPlan | null> {
  const profile = await client.townProfilesCollection.findOne({ userId, guildId });
  if (profile?.migrated_at) return null;
  const mining = await client.miningProfilesCollection.findOne({ userId, guildId });
  return {
    userId,
    guildId,
    ...planItems((mining || {}) as unknown as Record<string, number | undefined>, await boughtPasses(client, userId, guildId)),
    ...(await pendingQuests(client, userId, guildId)),
  };
}

/** 回傳 false 代表這個人已經搬過 */
export async function applyFor(client: Client, userId: string, guildId: string): Promise<boolean> {
  await getOrCreateTownProfile(client, userId, guildId);
  // 先標記再發，重跑時寧可漏發也不重發；漏掉的可依備份檔人工補
  const marked = await client.townProfilesCollection.updateOne(
    { userId, guildId, migrated_at: { $exists: false } },
    { $set: { migrated_at: new Date() } },
  );
  if (!marked.modifiedCount) return false;

  const pay = async (amount: number, source: string, meta: Record<string, unknown>) => {
    if (amount > 0) await grantCoins(client, { userId, guildId, amount, source, meta });
  };

  const { quests, milestones } = await pendingQuests(client, userId, guildId);
  for (const q of quests) {
    const res = await client.questProgressCollection.updateOne(
      { userId, guildId, questId: q.questId, period: q.period, completed: true, claimed: { $ne: true } },
      { $set: { claimed: true, claimedAt: new Date() } },
    );
    if (res.modifiedCount) await pay(q.coins, q.source, { questId: q.questId, period: q.period });
  }
  for (const ms of milestones) {
    await client.questProgressCollection.updateOne(
      { userId, guildId, questId: ms.id, period: ms.period },
      {
        $set: { claimed: true, claimedAt: new Date(), completed: true, milestone: true, progress: ms.count },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true },
    );
    await pay(ms.coins, "town_refund", { milestone: ms.id });
  }

  // 同一步歸零並取回原數量，避免跟玩家同時使用時多退
  const fields = ["cd_ticket_count", "batch_pass_count", ...POTIONS.map(([f]) => f)];
  const before = await client.miningProfilesCollection.findOneAndUpdate(
    { userId, guildId },
    { $set: Object.fromEntries(fields.map((f) => [f, 0])) },
    { returnDocument: "before" },
  );
  const items = planItems((before || {}) as unknown as Record<string, number | undefined>, await boughtPasses(client, userId, guildId));
  await pay(items.refundCoins, "town_refund", { tickets: items.tickets, potions: items.potions });
  if (items.supplies > 0) await grantSupplies(client, userId, guildId, items.supplies);

  await gameTitleService.grant(client, { userId, guildId, titleId: "town_elder", announce: false, source: "town_migration" });
  return true;
}
