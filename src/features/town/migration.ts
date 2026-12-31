// 開鎮搬遷：舊制道具折抵、幫玩家領掉舊任務、發元老稱號。由 scripts/townMigrate 執行一次。
import { randomUUID } from "node:crypto";
import type { Client } from "discord.js";
import { donation, questSystem, town } from "../../config";
import grantCoins = require("../economy/grantCoins");
import { periodKey } from "../quests/questService";
import { getItem } from "../shop/catalog";
import * as gameTitleService from "../gameTitles/gameTitleService";
import { getOrCreateTownProfile } from "./apService";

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

/** 搬遷當下買過的通行證算處理完了，重跑時只有之後新買的算付費 */
const unconvertedPasses = (bought: number, profile: { migrated_bought_passes?: number } | null) =>
  Math.max(0, bought - (profile?.migrated_bought_passes || 0));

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
    client.questProgressCollection
      .find({ $or: [{ completed: true, claimed: { $ne: true } }, { migration_due: { $exists: true } }] }, pick)
      .toArray(),
  ]);
  const players = new Map(docs.flat().map((d) => [`${d.guildId}:${d.userId}`, { userId: d.userId, guildId: d.guildId }]));
  return [...players.values()];
}

/** 第一次搬遷開始的時間；null 代表還沒搬過任何人 */
async function firstRunAt(client: Client): Promise<Date | null> {
  const first = await client.townProfilesCollection.findOne({ migrated_at: { $exists: true } }, { sort: { migrated_at: 1 } });
  return first?.migrated_at ?? null;
}

/** 元老只給第一次搬遷時就在的玩家，重跑不會發給後來才加入的人 */
async function wasHereBefore(client: Client, userId: string, guildId: string, since: Date | null) {
  if (!since) return true;
  const wallet = await client.userCoinsCollection.findOne({ userId, guildId });
  return !wallet?.createdAt || wallet.createdAt < since;
}

/** 上一次已經收走、但還沒發完的補償 */
async function unfinished(client: Client, userId: string, guildId: string) {
  const mining = await client.miningProfilesCollection.findOne({ userId, guildId });
  const quests = await client.questProgressCollection.find({ userId, guildId, migration_due: { $exists: true } }).toArray();
  return { payout: mining?.town_payout, quests };
}

/** 回傳 null 代表沒有東西要處理。搬過的人如果又拿到舊道具，或上次沒發完，重跑會補上。 */
export async function planFor(client: Client, userId: string, guildId: string): Promise<MigrationPlan | null> {
  const profile = await client.townProfilesCollection.findOne({ userId, guildId });
  const mining = await client.miningProfilesCollection.findOne({ userId, guildId });
  const plan = {
    userId,
    guildId,
    ...planItems(
      (mining || {}) as unknown as Record<string, number | undefined>,
      unconvertedPasses(await boughtPasses(client, userId, guildId), profile),
    ),
    ...(await pendingQuests(client, userId, guildId)),
  };
  const { payout, quests } = await unfinished(client, userId, guildId);
  if (payout) {
    plan.refundCoins += payout.coins;
    plan.supplies += payout.supplies;
  }
  for (const doc of quests) {
    plan.quests.push({ questId: doc.questId, period: doc.period, source: doc.migration_due!.source, coins: doc.migration_due!.coins });
  }
  const leftover = plan.refundCoins || plan.supplies || plan.quests.length || plan.milestones.length;
  if (leftover) return plan;
  if (profile?.migrated_elder) return null;
  if (profile?.migrated_at) return profile.elder_due ? plan : null;
  return (await wasHereBefore(client, userId, guildId, await firstRunAt(client))) ? plan : null;
}

/** 收走舊道具的同一次更新就記下該發多少，之後任何一步中斷都能照這份補完 */
async function collectItems(client: Client, userId: string, guildId: string): Promise<void> {
  const mining = await client.miningProfilesCollection.findOne({ userId, guildId });
  if (!mining || mining.town_payout) return;
  const counts = mining as unknown as Record<string, number | undefined>;
  const bought = await boughtPasses(client, userId, guildId);
  const profile = await client.townProfilesCollection.findOne({ userId, guildId });
  const items = planItems(counts, unconvertedPasses(bought, profile));
  if (!items.refundCoins && !items.supplies) return;
  const fields = ["cd_ticket_count", "batch_pass_count", ...POTIONS.map(([f]) => f)].filter((f) => counts[f]);
  const res = await client.miningProfilesCollection.updateOne(
    // 數量被玩家同時用掉就不成立，丟給下一輪重算，避免多退
    { userId, guildId, town_payout: { $exists: false }, ...Object.fromEntries(fields.map((f) => [f, counts[f]])) },
    {
      $set: {
        ...Object.fromEntries(fields.map((f) => [f, 0])),
        town_payout: {
          id: randomUUID(),
          coins: items.refundCoins,
          supplies: items.supplies,
          bought,
          tickets: items.tickets,
          potions: items.potions,
        },
      },
    },
  );
  if (!res.modifiedCount) throw new Error("舊道具數量剛好變動，下一輪再處理");
}

async function payItems(client: Client, userId: string, guildId: string): Promise<void> {
  const { payout } = await unfinished(client, userId, guildId);
  if (!payout) return;
  const { id, coins, supplies, bought, tickets, potions } = payout;
  if (coins > 0) {
    await grantCoins(client, { userId, guildId, amount: coins, source: "town_refund", meta: { tickets, potions }, onceKey: `town:${id}` });
  }
  await client.townProfilesCollection.updateOne(
    { userId, guildId, migration_paid: { $ne: id } },
    {
      $inc: { supply_count: supplies, rev: 1 },
      $set: { migrated_bought_passes: bought, updatedAt: new Date() },
      $push: { migration_paid: id },
    },
  );
  await client.miningProfilesCollection.updateOne({ userId, guildId, "town_payout.id": id }, { $unset: { town_payout: "" } });
}

async function collectQuests(client: Client, userId: string, guildId: string): Promise<void> {
  const { quests, milestones } = await pendingQuests(client, userId, guildId);
  for (const q of quests) {
    await client.questProgressCollection.updateOne(
      { userId, guildId, questId: q.questId, period: q.period, completed: true, claimed: { $ne: true } },
      { $set: { claimed: true, claimedAt: new Date(), migration_due: { coins: q.coins, source: q.source } } },
    );
  }
  for (const ms of milestones) {
    await client.questProgressCollection
      .updateOne(
        { userId, guildId, questId: ms.id, period: ms.period, claimed: { $ne: true } },
        {
          $set: {
            claimed: true,
            claimedAt: new Date(),
            completed: true,
            milestone: true,
            progress: ms.count,
            migration_due: { coins: ms.coins, source: "town_refund" },
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true },
      )
      .catch((error: { code?: number }) => {
        // 唯一索引擋下＝玩家自己剛領走了
        if (error.code !== 11000) throw error;
      });
  }
}

async function payQuests(client: Client, userId: string, guildId: string): Promise<void> {
  const { quests } = await unfinished(client, userId, guildId);
  for (const doc of quests) {
    const { coins, source } = doc.migration_due!;
    if (coins > 0) {
      await grantCoins(client, {
        userId,
        guildId,
        amount: coins,
        source,
        meta: { questId: doc.questId, period: doc.period },
        onceKey: `town:quest:${doc.period}:${doc.questId}`,
      });
    }
    await client.questProgressCollection.updateOne({ _id: doc._id }, { $unset: { migration_due: "" } });
  }
}

/** 先記帳、再發放、發完才銷帳，所以可以在任何一步中斷後重跑，不會少發也不會重複發 */
export async function applyFor(client: Client, userId: string, guildId: string): Promise<void> {
  await getOrCreateTownProfile(client, userId, guildId);
  const elder = await wasHereBefore(client, userId, guildId, await firstRunAt(client));
  await client.townProfilesCollection.updateOne(
    { userId, guildId, migrated_at: { $exists: false } },
    // 資格要在發幣前定下來：發幣會替沒有錢包的人開戶，重試時再看開戶時間就會誤判成新玩家
    { $set: { migrated_at: new Date(), elder_due: elder } },
  );
  const profile = await client.townProfilesCollection.findOne({ userId, guildId });

  // 上次沒發完的先補，才輪得到收新的
  await payItems(client, userId, guildId);
  await collectQuests(client, userId, guildId);
  await payQuests(client, userId, guildId);
  await collectItems(client, userId, guildId);
  await payItems(client, userId, guildId);

  if (profile?.elder_due) {
    await gameTitleService.grant(client, { userId, guildId, titleId: "town_elder", announce: false, source: "town_migration" });
    await client.townProfilesCollection.updateOne({ userId, guildId }, { $set: { migrated_elder: true } });
  }
}
