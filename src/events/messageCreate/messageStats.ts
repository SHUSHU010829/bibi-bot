import { DateTime } from "luxon";
import type { Client, Message } from "discord.js";
import logger = require("../../utils/logger");

async function messageStats(client: Client, message: Message) {
  // 忽略機器人的訊息
  if (message.author.bot) return;

  // 確保在伺服器中
  if (!message.guild) return;
  const msg = message as Message<true>;

  try {
    const messageStatsCollection = client.messageStatsCollection;
    const channelActivityCollection = client.channelActivityCollection;

    // 檢查資料庫集合是否已初始化
    if (!messageStatsCollection || !channelActivityCollection) {
      return; // 靜默返回，避免日誌過多
    }

    // DateTime.now() 一定有效，toISODate() 不會回 null
    const today = DateTime.now().setZone("Asia/Taipei").toISODate() as string; // 格式: 2025-12-01

    // 更新用戶訊息統計
    await messageStatsCollection.updateOne(
      {
        userId: msg.author.id,
        guildId: msg.guild.id,
        channelId: msg.channel.id,
        date: today,
      },
      {
        $inc: { messageCount: 1 },
        $set: {
          username: msg.author.username,
          channelName: msg.channel.name,
          lastMessageAt: new Date(),
        },
      },
      { upsert: true }
    );

    // 更新頻道活躍度統計
    await channelActivityCollection.updateOne(
      {
        channelId: msg.channel.id,
        guildId: msg.guild.id,
        date: today,
      },
      {
        $inc: { messageCount: 1 },
        $addToSet: { activeUsers: msg.author.id },
        $set: {
          channelName: msg.channel.name,
          lastActivityAt: new Date(),
        },
      },
      { upsert: true }
    );
  } catch (error) {
    logger.error(`Message stats tracking error:\n${error}`);
  }
}

export = messageStats;
