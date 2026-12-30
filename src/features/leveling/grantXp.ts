import { DateTime } from "luxon";
import type { Client, GuildMember, SendableChannels } from "discord.js";
import type { MatchKeysAndValues, UpdateFilter } from "mongodb";
import { getLevelProgress } from "../../utils/levelMath";
import { levelSystem, coinSystem } from "../../config";
import { getCurrentMultiplier } from "../../utils/xpMultiplier";
import type { XpSource } from "../../utils/xpMultiplier";
import { getTwitchSubBonus } from "../../utils/twitchSubBonus";
import { getServerBoostBonus } from "../../utils/serverBoostBonus";
import { getActiveBuffMultiplier } from "../shop/activeBuff";
import type { Badge } from "./badgeDefinitions";
import type { UserLevelsDoc } from "../../types/db";
import type { GrantXpOpts, GrantXpResult } from "./types";
import syncLevelRoles = require("./levelRoles");
import announceLevelUp = require("./levelUpAnnouncer");
import checkBadges = require("./badgeChecker");
import grantCoins = require("../economy/grantCoins");
import logger = require("../../utils/logger");

async function grantXp(
  client: Client,
  opts: GrantXpOpts,
): Promise<GrantXpResult | null> {
  if (!client.userLevelsCollection) return null;
  if (!opts.amount || opts.amount <= 0) return null;

  const tz = levelSystem?.daily?.resetTimezone || "Asia/Taipei";
  const today = DateTime.now().setZone(tz).toISODate() as string;

  // XP 倍率事件（admin/boost 一次性 grant 不套用倍率）
  const skipMultipliers = ["admin", "boost"].includes(opts.source);
  const eventInfo = skipMultipliers
    ? { multiplier: 1, names: [] as string[] }
    : getCurrentMultiplier(opts.source as XpSource, DateTime.now().setZone(tz));
  const twitchInfo = skipMultipliers
    ? { multiplier: 1, name: null }
    : getTwitchSubBonus(opts.member, opts.source);
  const boostInfo = skipMultipliers
    ? { multiplier: 1, name: null }
    : getServerBoostBonus(opts.member, opts.source);
  const baseAmount = opts.amount;
  const buffMultiplier = skipMultipliers
    ? 1
    : await getActiveBuffMultiplier(
        client,
        opts.userId,
        opts.guildId,
        "xp_boost",
      ).catch(() => 1);
  // 世界事件 XP 加成（xp_boost_pct）。worldEventBuffs 與這支互相引用，所以留在函式內 require。
  const worldEventXpMult = skipMultipliers
    ? 1
    : (require("../worldEvent/worldEventBuffs") as typeof import("../worldEvent/worldEventBuffs")).getXpMultiplier(opts.guildId);
  const totalMultiplier =
    eventInfo.multiplier *
    twitchInfo.multiplier *
    boostInfo.multiplier *
    buffMultiplier *
    worldEventXpMult;
  if (totalMultiplier > 1) {
    opts.amount = Math.floor(opts.amount * totalMultiplier);
  }

  if (client.levelTransactionsCollection) {
    client.levelTransactionsCollection
      .insertOne({
        userId: opts.userId,
        guildId: opts.guildId,
        amount: opts.amount,
        source: opts.source,
        meta: opts.meta || {},
        date: today,
        createdAt: new Date(),
      })
      .catch((e) => logger.error(`insert level transaction: ${e}`));
  }

  const counterField = opts.counterField || `xpFrom_${opts.source}`;
  // $inc 的 key 是動態的（counterField 由呼叫端或 source 決定），所以先組可寫的物件再轉型。
  const inc: Record<string, number> = {
    totalXp: opts.amount,
    [counterField]: opts.amount,
  };
  if (opts.incrementMessages) inc.totalMessages = 1;
  if (opts.incrementVoiceMinutes)
    inc.totalVoiceMinutes = opts.incrementVoiceMinutes;
  if (opts.incrementReactionsReceived)
    inc.totalReactionsReceived = opts.incrementReactionsReceived;

  const setOnInsert = {
    userId: opts.userId,
    guildId: opts.guildId,
    streak: 0,
    longestStreak: 0,
    totalCheckins: 0,
    badges: [] as string[],
    title: null,
    cardAccent: levelSystem?.card?.defaultAccent || "default",
    createdAt: new Date(),
  };

  const set: Record<string, unknown> = {
    username: opts.username,
    updatedAt: new Date(),
  };
  if (opts.avatarHash !== undefined) set.avatarHash = opts.avatarHash;

  // mongodb v6 的 findOneAndUpdate 直接回文件，原本的 `result.value || result` 是 v5 殘留。
  const after = await client.userLevelsCollection.findOneAndUpdate(
    { userId: opts.userId, guildId: opts.guildId },
    {
      // counterField 是動態 key（呼叫端給，或 `xpFrom_<source>`），
      // 驅動的 $inc 型別列不出這種欄位。
      $inc: inc as UpdateFilter<UserLevelsDoc>["$inc"],
      $set: set as MatchKeysAndValues<UserLevelsDoc>,
      $setOnInsert: setOnInsert as MatchKeysAndValues<UserLevelsDoc>,
    },
    { upsert: true, returnDocument: "after" },
  );

  if (!after) return null;

  // 用 findOneAndUpdate 之後反推 beforeXp，避免 findOne→update 之間的 race
  const beforeXp = Math.max(0, (after.totalXp || 0) - opts.amount);
  const beforeLevel = getLevelProgress(beforeXp).level;

  const afterProgress = getLevelProgress(after.totalXp);
  const afterLevel = afterProgress.level;

  if (after.level !== afterLevel) {
    await client.userLevelsCollection.updateOne(
      { _id: after._id },
      { $set: { level: afterLevel } },
    );
    after.level = afterLevel;
  }

  // 徽章檢查（先寫 DB，拿到本次新解鎖的徽章，由呼叫端決定要不要顯示）
  let newlyUnlocked: Badge[] = [];
  try {
    newlyUnlocked = await checkBadges(client, after);
    if (newlyUnlocked.length > 0) {
      after.badges = [...(after.badges || []), ...newlyUnlocked.map((b) => b.id)];
    }
  } catch (e) {
    logger.error(`checkBadges: ${e}`);
  }

  if (afterLevel > beforeLevel) {
    logger.info(
      `[LEVEL] ${opts.username} ${beforeLevel} → ${afterLevel} (+${opts.amount} from ${opts.source})`
        );

    // 升級金幣獎勵（每升一級 → level × coinsPerLevel；觸到 milestone → 額外發放）
    if (coinSystem?.enabled && client.userCoinsCollection) {
      const coinsPerLevel = coinSystem.levelUp?.coinsPerLevel ?? 0;
      const softCapLevel = coinSystem.levelUp?.softCapLevel ?? 0;
      const softCapDivisor = coinSystem.levelUp?.softCapDivisor ?? 1;
      const milestones: Record<string, number> =
        coinSystem.levelUp?.milestones || {};
      for (let lv = beforeLevel + 1; lv <= afterLevel; lv += 1) {
        if (coinsPerLevel > 0) {
          let coinReward = lv * coinsPerLevel;
          if (softCapLevel > 0 && lv > softCapLevel && softCapDivisor > 1) {
            const baseAtCap = softCapLevel * coinsPerLevel;
            const overflow = (lv - softCapLevel) * coinsPerLevel;
            coinReward = baseAtCap + Math.floor(overflow / softCapDivisor);
          }
          grantCoins(client, {
            userId: opts.userId,
            guildId: opts.guildId,
            username: opts.username,
            avatarHash: opts.avatarHash,
            amount: coinReward,
            source: "levelup",
            meta: { level: lv },
            member: opts.member,
          }).catch((e) => logger.error(`grantCoins levelup: ${e}`));
        }
        const msReward = milestones[String(lv)];
        if (msReward && msReward > 0) {
          grantCoins(client, {
            userId: opts.userId,
            guildId: opts.guildId,
            username: opts.username,
            avatarHash: opts.avatarHash,
            amount: msReward,
            source: "milestone",
            meta: { level: lv },
            member: opts.member,
          }).catch((e) => logger.error(`grantCoins milestone: ${e}`));
        }
      }
    }

    // 等級身分組同步（fire-and-forget，失敗不影響回傳）
    if (opts.member) {
      syncLevelRoles(client, opts.member, afterLevel).catch((e) =>
        logger.error(`syncLevelRoles: ${e}`),
      );
    }

    // 升級公告（內部會判斷是否 milestone），同時把當下解鎖的徽章帶下去
    announceLevelUp(client, {
      member: opts.member,
      guildId: opts.guildId,
      channel: opts.channel,
      beforeLevel,
      afterLevel,
      after,
      newBadges: newlyUnlocked,
    }).catch((e) => logger.error(`announceLevelUp: ${e}`));
  }

  return {
    before: beforeLevel,
    after: afterLevel,
    doc: after,
    newBadges: newlyUnlocked,
    baseAmount,
    grantedAmount: opts.amount,
    eventNames: eventInfo.names,
    multiplier: totalMultiplier,
    eventMultiplier: eventInfo.multiplier,
    twitchSubName: twitchInfo.name,
    twitchSubMultiplier: twitchInfo.multiplier,
    boostBonusName: boostInfo.name,
    boostBonusMultiplier: boostInfo.multiplier,
  };
}

export = grantXp;
