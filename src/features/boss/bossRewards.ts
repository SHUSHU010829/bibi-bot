import type { Client, Guild, GuildMember } from "discord.js";
import type { UpdateFilter } from "mongodb";
import { boss, guildClub } from "../../config";
import grantCoins = require("../economy/grantCoins");
import grantActivityXp = require("../leveling/grantActivityXp");
import * as gameTitleService from "../gameTitles/gameTitleService";
import * as guildClubContribution from "../guildClub/guildClubContribution";
import type { GuildClub } from "../../types/db";
import type { BossGuildAggregate, BossGuildSyncCfg, BossSettlement } from "./bossTypes";
import logger = require("../../utils/logger");

const RARE_KEY = "legendary_fragments";

/** 玩家所屬公會（這支只需要這三個欄位） */
interface Membership {
  guild_club_id: string;
  name: string;
  level?: number;
}

/** 公會在這場的累積（每場只寫一次庫，避免每攻擊一次就寫） */
interface ClubBucket {
  name: string;
  level?: number;
  dmgSum: number;
  contributors: number;
  dripTreasury: number;
  lockedTreasury: number;
  lockedBreakdown: { killer: number; mvp: number };
}

async function grantRare(
  client: Client,
  { userId, guildId, qty }: { userId: string; guildId: string; qty: number },
): Promise<void> {
  if (!client.miningProfilesCollection || qty <= 0) return;
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: { [RARE_KEY]: qty }, $set: { updatedAt: new Date() } },
    { upsert: true },
  );
}

async function grantDiamond(
  client: Client,
  { userId, guildId, qty }: { userId: string; guildId: string; qty: number },
): Promise<void> {
  if (!client.miningProfilesCollection || qty <= 0) return;
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      $inc: { "backpack.diamond": qty, "lifetime_ore.diamond": qty },
      $set: { updatedAt: new Date() },
    },
    { upsert: true },
  ).catch(() => {});
}

async function fetchMember(
  guild: Guild | null | undefined,
  userId: string,
): Promise<GuildMember | null> {
  if (!guild) return null;
  return guild.members.fetch(userId).catch(() => null);
}

// 解算玩家所屬公會（用於 B/C 連動）。回傳 { guild_club_id, name, level } 或 null。
async function lookupMembership(
  client: Client,
  userId: string,
  guildId: string,
): Promise<Membership | null> {
  if (!guildClub?.enabled) return null;
  if (!client?.guildClubMembersCollection || !client?.guildsClubCollection) return null;
  const m = await client.guildClubMembersCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  if (!m) return null;
  const club = await client.guildsClubCollection
    .findOne({ guild_club_id: m.guild_club_id, disbanded_at: null })
    .catch(() => null);
  if (!club) return null;
  return { guild_club_id: club.guild_club_id, name: club.name, level: club.level };
}

// 把累積出來的金額入帳到指定公會。`locked=true` 用 locked_entries（有解鎖期），
// `locked=false` 直接進可分配 treasury_current；兩者都會推升 treasury（升級用累積）。
async function depositToClub(
  client: Client,
  {
    clubId,
    amount,
    locked,
    source,
    meta,
    lockMs,
  }: {
    clubId: string;
    amount: number;
    locked: boolean;
    source: string;
    meta?: Record<string, unknown>;
    lockMs?: number;
  },
): Promise<GuildClub | null> {
  if (!client?.guildsClubCollection || amount <= 0) return null;
  const now = new Date();
  let update: UpdateFilter<GuildClub>;
  if (locked) {
    const unlocksAt = new Date(now.getTime() + (lockMs || 0));
    update = {
      $inc: { treasury: amount, treasury_locked: amount },
      $push: {
        locked_entries: {
          amount,
          unlocksAt,
          source,
          ...meta,
        },
      },
      $set: { updated_at: now },
    };
  } else {
    update = {
      $inc: { treasury: amount, treasury_current: amount },
      $set: { updated_at: now },
    };
  }
  const upd = await client.guildsClubCollection.findOneAndUpdate(
    { guild_club_id: clubId, disbanded_at: null },
    update,
    { returnDocument: "after" },
  ).catch(() => null);
  const updDoc = (upd as { value?: GuildClub })?.value || (upd as GuildClub | null);
  if (!updDoc) return null;
  await client.guildClubLogsCollection.insertOne({
    guild_club_id: clubId,
    user_id: null,
    amount,
    source,
    meta: meta || {},
    createdAt: now,
  }).catch(() => {});
  return updDoc;
}

// 參加獎：只要出手就有，依本場傷害分檔加碼（金幣 / 經驗 / 傳說碎片 / 鑽石）。
// BOSS 逃離也照發——討伐失敗不等於白打。
async function grantParticipation(
  client: Client,
  guild: Guild | null,
  settlement: BossSettlement,
): Promise<void> {
  const guildId = guild?.id || settlement.bossDoc.guild_id;
  for (const p of settlement.payouts) {
    const tier = p.participation;
    if (!tier) continue;
    const member = await fetchMember(guild, p.userId);
    const username = member?.user?.username || p.username || p.userId;
    if (tier.coins > 0) {
      await grantCoins(client, {
        userId: p.userId,
        guildId,
        username,
        member,
        amount: tier.coins,
        source: "boss_participation",
      }).catch((e: Error) => logger.error(`[BOSS] grant participation fail ${p.userId}: ${e.message}`));
    }
    if (tier.xp > 0) {
      p.participationXp = await grantActivityXp(client, "boss", {
        userId: p.userId,
        guildId,
        username,
        member,
        amount: tier.xp,
        meta: { boss_id: settlement.bossDoc.boss_id, kind: "participation" },
      }).catch(() => 0);
    }
    if (tier.rare > 0) {
      await grantRare(client, { userId: p.userId, guildId, qty: tier.rare });
    }
    if (tier.diamond > 0) {
      await grantDiamond(client, { userId: p.userId, guildId, qty: tier.diamond });
    }
  }
}

export async function distribute(
  client: Client,
  guild: Guild | null,
  settlement: BossSettlement,
): Promise<void> {
  await grantParticipation(client, guild, settlement);
  // 一條血都沒打爆就逃走＝只有參加獎。打爆過血條的話，排名掉落已在 settleBoss 依比例縮好；
  // 擊殺紅利 / 尾刀 / 首刀 / 稱號 / 公會鎖定金各自檢查 killed。
  if (!settlement.rewarded) {
    settlement.guildAggregates = [];
    return;
  }
  const guildId = guild?.id || settlement.bossDoc.guild_id;
  // 預先建立 userId → membership 快取（B/C 都會用到）
  const userIds = new Set<string>();
  for (const p of settlement.payouts) userIds.add(p.userId);
  if (settlement.killerUserId) userIds.add(settlement.killerUserId);
  if (settlement.mvpUserId) userIds.add(settlement.mvpUserId);
  if (settlement.firstStrikerUserId) userIds.add(settlement.firstStrikerUserId);
  const membershipByUser = new Map<string, Membership>();
  for (const uid of userIds) {
    const m = await lookupMembership(client, uid, guildId);
    if (m) membershipByUser.set(uid, m);
  }

  // 公會聚合（每場結算一次，避免每攻擊一次寫庫）
  const sync = (boss?.guildSync || {}) as BossGuildSyncCfg;
  const dmgContribRatio = sync.damageContributionRatio || 0;
  const dmgTreasuryRatio = sync.damageTreasuryRatio || 0;
  const killerTreasuryRatio = sync.killerTreasuryRatio || 0;
  const mvpTreasuryRatio = sync.mvpTreasuryRatio || 0;
  const lockMs = (sync.treasuryLockHours || 0) * 3600 * 1000;
  // perClub: { clubId: { name, dmgSum, dripTreasury, lockedTreasury, lockedBreakdown } }
  const perClub = new Map<string, ClubBucket>();
  const getBucket = (m: Membership): ClubBucket => {
    if (!perClub.has(m.guild_club_id)) {
      perClub.set(m.guild_club_id, {
        name: m.name,
        level: m.level,
        dmgSum: 0,
        contributors: 0,
        dripTreasury: 0,
        lockedTreasury: 0,
        lockedBreakdown: { killer: 0, mvp: 0 },
      });
    }
    return perClub.get(m.guild_club_id)!;
  };

  for (const p of settlement.payouts) {
    const member = await fetchMember(guild, p.userId);
    const username = member?.user?.username || p.username || p.userId;

    if (p.share > 0) {
      await grantCoins(client, {
        userId: p.userId,
        guildId,
        username,
        member,
        amount: p.share,
        source: "boss_loot",
      }).catch((e: Error) => logger.error(`[BOSS] grant share fail ${p.userId}: ${e.message}`));
    }
    if (p.killBonus > 0) {
      await grantCoins(client, {
        userId: p.userId,
        guildId,
        username,
        member,
        amount: p.killBonus,
        source: "boss_kill_bonus",
      }).catch(() => {});
    }
    if (p.killerBonus) {
      await grantCoins(client, {
        userId: p.userId,
        guildId,
        username,
        member,
        amount: p.killerBonus,
        source: "boss_killer",
      }).catch(() => {});
    }
    if (p.firstStrikeBonus) {
      await grantCoins(client, {
        userId: p.userId,
        guildId,
        username,
        member,
        amount: p.firstStrikeBonus,
        source: "boss_first_strike",
      }).catch(() => {});
    }
    // 擊殺加碼經驗：把牠打死時，所有有輸出的參戰者多拿一筆 XP（結算獎勵）。
    const killXpBonus = boss?.rewards?.killXpBonus ?? 0;
    if (settlement.killed && killXpBonus > 0 && p.damage > 0) {
      const xp = await grantActivityXp(client, "boss", {
        userId: p.userId,
        guildId,
        username,
        member,
        amount: killXpBonus,
        meta: { boss_id: settlement.bossDoc.boss_id, kind: "kill_bonus" },
      });
      p.xpBonus = xp;
    }
    const totalRare = (p.rareReward || 0) + (p.killerRare || 0);
    if (totalRare > 0) {
      await grantRare(client, { userId: p.userId, guildId, qty: totalRare });
    }
    const diamondReward = p.diamondReward || 0;
    if (diamondReward > 0) {
      await grantDiamond(client, { userId: p.userId, guildId, qty: diamondReward });
    }

    // ── B: 個人公會貢獻 ──────────────────────────────
    const mb = membershipByUser.get(p.userId);
    if (mb && sync.enabled !== false && dmgContribRatio > 0 && p.damage > 0) {
      const contribPoints = Math.floor(p.damage * dmgContribRatio);
      if (contribPoints > 0) {
        await guildClubContribution.addContribution(client, {
          userId: p.userId,
          guildId,
          guildClubId: mb.guild_club_id,
          amount: contribPoints,
        }).catch(() => {});
        p.guildContribution = contribPoints;
        p.guildClubName = mb.name;
      }
    }

    // ── 公會聚合（drip + C 用）──────────────────────
    if (mb && sync.enabled !== false) {
      const bucket = getBucket(mb);
      if (p.damage > 0) bucket.dmgSum += p.damage;
      bucket.contributors += 1;
      if (dmgTreasuryRatio > 0 && p.damage > 0) {
        bucket.dripTreasury += Math.floor(p.damage * dmgTreasuryRatio);
      }
      const isKiller = settlement.killerUserId === p.userId;
      const isMvp = settlement.mvpUserId === p.userId;
      if (isKiller && killerTreasuryRatio > 0 && (p.killerBonus || 0) > 0) {
        const cut = Math.floor((p.killerBonus || 0) * killerTreasuryRatio);
        if (cut > 0) {
          bucket.lockedTreasury += cut;
          bucket.lockedBreakdown.killer += cut;
        }
      }
      const mvpLoot = (p.share || 0) + (p.barCoins || 0);
      if (settlement.killed && isMvp && mvpTreasuryRatio > 0 && mvpLoot > 0) {
        const cut = Math.floor(mvpLoot * mvpTreasuryRatio);
        if (cut > 0) {
          bucket.lockedTreasury += cut;
          bucket.lockedBreakdown.mvp += cut;
        }
      }
    }
  }

  // ── 公會聚合入帳（drip 直入可分配 / 鎖定條目）──────
  const guildAggregates: BossGuildAggregate[] = [];
  for (const [clubId, b] of perClub.entries()) {
    let totalDeposited = 0;
    if (b.dripTreasury > 0) {
      await depositToClub(client, {
        clubId,
        amount: b.dripTreasury,
        locked: false,
        source: "boss_damage_share",
        meta: {
          boss_id: settlement.bossDoc.boss_id,
          damage_sum: b.dmgSum,
          contributors: b.contributors,
        },
      }).catch(() => {});
      totalDeposited += b.dripTreasury;
    }
    if (b.lockedTreasury > 0) {
      await depositToClub(client, {
        clubId,
        amount: b.lockedTreasury,
        locked: true,
        source: "boss_bonus_share",
        meta: {
          boss_id: settlement.bossDoc.boss_id,
          breakdown: b.lockedBreakdown,
          lockHours: sync.treasuryLockHours || 0,
        },
        lockMs,
      }).catch(() => {});
      totalDeposited += b.lockedTreasury;
    }
    guildAggregates.push({
      guild_club_id: clubId,
      name: b.name,
      level: b.level,
      damage: b.dmgSum,
      contributors: b.contributors,
      treasuryAdded: totalDeposited,
      treasuryLocked: b.lockedTreasury,
      treasuryUnlocked: b.dripTreasury,
    });
  }
  guildAggregates.sort((a, b) => b.damage - a.damage);
  settlement.guildAggregates = guildAggregates;
  settlement.guildSync = sync;

  // 稱號授予
  if (settlement.killerUserId) {
    const member = await fetchMember(guild, settlement.killerUserId);
    await gameTitleService.grant(client, {
      userId: settlement.killerUserId,
      guildId,
      member,
      titleId: "dragon_slayer",
      source: "boss",
    }).catch(() => {});
    // 屠龍累積與地下城 mini-BOSS 共用 dragon_slayer_kills；龍裔由 RESOLVER 統一判定
    await client.miningProfilesCollection?.updateOne(
      { userId: settlement.killerUserId, guildId },
      { $inc: { dragon_slayer_kills: 1 }, $set: { updatedAt: new Date() } },
      { upsert: true },
    ).catch(() => {});
    await gameTitleService.check(
      client,
      { userId: settlement.killerUserId, guildId, member },
      ["boss"],
    ).catch(() => {});
  }
  if (settlement.killed && settlement.mvpUserId) {
    const member = await fetchMember(guild, settlement.mvpUserId);
    await gameTitleService.grant(client, {
      userId: settlement.mvpUserId,
      guildId,
      member,
      titleId: "boss_mvp",
      source: "boss",
    }).catch(() => {});
  }
  if (settlement.comboMvpUserId) {
    const member = await fetchMember(guild, settlement.comboMvpUserId);
    await gameTitleService.grant(client, {
      userId: settlement.comboMvpUserId,
      guildId,
      member,
      titleId: "combo_starter",
      source: "boss",
    }).catch(() => {});
  }
  if (settlement.punchingBagUserId) {
    const member = await fetchMember(guild, settlement.punchingBagUserId);
    await gameTitleService.grant(client, {
      userId: settlement.punchingBagUserId,
      guildId,
      member,
      titleId: "punching_bag",
      source: "boss",
    }).catch(() => {});
  }
}
