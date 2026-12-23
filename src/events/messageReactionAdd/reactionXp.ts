import { DateTime } from "luxon";
import { levelSystem, coinSystem, questSystem } from "../../config";
import grantXp = require("../../features/leveling/grantXp");
import grantCoins = require("../../features/economy/grantCoins");
import * as questService from "../../features/quests/questService";
import notifyQuestClaim = require("../../features/quests/notifyQuestClaim");
import type { Client, GuildMember, Message, MessageReaction, User } from "discord.js";
import logger = require("../../utils/logger");

const COOLDOWN_MS = 30 * 1000;

async function reactionXp(client: Client, reaction: MessageReaction, user: User) {
  try {
    if (!levelSystem?.enabled) return;
    if (!client.userLevelsCollection || !client.levelTransactionsCollection) return;

    const cfg = levelSystem.reaction;
    if (!cfg || !cfg.xpPerReactionReceived) return;

    if (user.bot) return;

    // partial reactions 需 fetch
    if (reaction.partial) {
      try {
        await reaction.fetch();
      } catch {
        return;
      }
    }
    const message = reaction.message;
    if (message.partial) {
      try {
        await message.fetch();
      } catch {
        return;
      }
    }
    if (!message.guild) return;
    if (!message.author || message.author.bot) return;
    // 上面已 fetch 過 partial，而且確認在伺服器裡
    const msg = message as Message<true>;

    // 不給自己加 reaction 的 XP
    if (msg.author.id === user.id) return;

    // Cooldown 改用 DB 查詢：同一個 (reactor, author) 配對 30 秒一次
    const recent = await client.levelTransactionsCollection.findOne(
      {
        userId: msg.author.id,
        guildId: msg.guild.id,
        source: "reaction",
        "meta.reactorId": user.id,
        createdAt: { $gt: new Date(Date.now() - COOLDOWN_MS) },
      },
      { projection: { _id: 1 } },
    );
    if (recent) return;

    const authorMember = await msg.guild.members
      .fetch(msg.author.id)
      .catch(() => null);

    // 人氣王任務：作者本週收到反應 +1（已排除自反應 + 同 reactor 30s cooldown）
    // 必須在 daily XP cap 檢查之前計入，否則 cap 達標後當天剩餘反應不會推進週任務
    if (questSystem?.enabled && client.questProgressCollection) {
      const claimCtx = {
        member: authorMember,
        username: msg.author.username,
      };
      const notifyCtx = {
        user: msg.author,
        userId: msg.author.id,
        guildId: msg.guild.id,
      };
      questService
        .incrementProgress(
          client,
          msg.author.id,
          msg.guild.id,
          "weekly_popular",
          1,
          claimCtx
        )
        .then((res) => {
          if (res?.autoClaimed) {
            notifyQuestClaim(client, notifyCtx, res.autoClaimed).catch(() => {});
          }
        })
        .catch((e) => logger.error(`quest weekly_popular: ${e}`));
    }

    // 每日 cap：累積今天 author 已經從 reaction 拿了多少 XP
    const tz = levelSystem.daily?.resetTimezone || "Asia/Taipei";
    // DateTime.now() 一定有效，toISODate() 不會回 null
    const today = DateTime.now().setZone(tz).toISODate() as string;
    const cap = cfg.dailyCapPerUser ?? 50;

    const todayAgg = await client.levelTransactionsCollection
      .aggregate([
        {
          $match: {
            userId: msg.author.id,
            guildId: msg.guild.id,
            source: "reaction",
            date: today,
          },
        },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ])
      .toArray();
    const earnedToday = todayAgg[0]?.total || 0;
    if (earnedToday >= cap) return;

    const xp = Math.min(cfg.xpPerReactionReceived, cap - earnedToday);

    await grantXp(client, {
      userId: msg.author.id,
      guildId: msg.guild.id,
      username: msg.author.username,
      avatarHash: msg.author.avatar,
      amount: xp,
      source: "reaction",
      counterField: "xpFromReaction",
      incrementReactionsReceived: 1,
      meta: {
        channelId: msg.channelId,
        messageId: msg.id,
        reactorId: user.id,
        emoji: reaction.emoji?.name || "?",
      },
      channel: msg.channel,
      member: authorMember,
    });

    // 反應金幣：每 N 個反應給 1 金幣（counter 存在 userCoinsCollection 上）
    await tryGrantReactionCoin(client, msg, authorMember, today, user, reaction);
  } catch (error) {
    logger.error(`reactionXp:\n${error}`);
  }
};

async function tryGrantReactionCoin(
  client: Client,
  message: Message<true>,
  authorMember: GuildMember | null,
  today: string,
  reactor: User,
  reaction: MessageReaction,
) {
  if (!coinSystem?.enabled) return;
  if (!client.userCoinsCollection || !client.coinTransactionsCollection) return;
  const cfg = coinSystem.reaction;
  if (!cfg) return;
  const reactionsPerCoin = cfg.reactionsPerCoin ?? 2;
  if (reactionsPerCoin <= 0) return;

  // atomic counter：每滿 reactionsPerCoin 才給 1 金幣
  const update = await client.userCoinsCollection.findOneAndUpdate(
    { userId: message.author.id, guildId: message.guild.id },
    {
      $inc: { reactionCounter: 1 },
      $setOnInsert: {
        userId: message.author.id,
        guildId: message.guild.id,
        createdAt: new Date(),
      },
    },
    { upsert: true, returnDocument: "after" },
  );
  const counter = update?.reactionCounter || 0;
  if (counter < reactionsPerCoin) return;

  // 達標 → 重置計數，發 1 金幣
  await client.userCoinsCollection.updateOne(
    { userId: message.author.id, guildId: message.guild.id },
    { $set: { reactionCounter: 0 } },
  );

  await grantCoins(client, {
    userId: message.author.id,
    guildId: message.guild.id,
    username: message.author.username,
    avatarHash: message.author.avatar,
    amount: 1,
    source: "reaction",
    meta: {
      channelId: message.channelId,
      messageId: message.id,
      reactorId: reactor.id,
      emoji: reaction.emoji?.name || "?",
    },
    member: authorMember,
  });
}

export = reactionXp;
