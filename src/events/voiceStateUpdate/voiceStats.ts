import "colors";
import { DateTime } from "luxon";
import type { Client, VoiceBasedChannel, VoiceState } from "discord.js";

// 儲存用戶進入語音頻道的時間
const voiceJoinTimes = new Map();

async function voiceStats(client: Client, oldState: VoiceState, newState: VoiceState) {
  try {
    const voiceStatsCollection = client.voiceStatsCollection;

    // 檢查資料庫集合是否已初始化
    if (!voiceStatsCollection) {
      return; // 靜默返回，避免日誌過多
    }

    const member = newState.member || oldState.member;
    const guild = newState.guild || oldState.guild;
    // 成員已離開伺服器時兩邊的 member 都可能是 null
    if (!member) return;

    // 忽略機器人
    if (member.user.bot) return;

    const userId = member.id;
    const guildId = guild.id;
    // DateTime.now() 一定有效，toISODate() 不會回 null
    const today = DateTime.now().setZone("Asia/Taipei").toISODate() as string;

    // 用戶加入語音頻道
    if (!oldState.channelId && newState.channelId) {
      // channelId 有值代表 channel 也在
      const joinedChannel = newState.channel as VoiceBasedChannel;
      voiceJoinTimes.set(`${userId}-${guildId}`, {
        channelId: newState.channelId,
        channelName: joinedChannel.name,
        joinedAt: new Date(),
      });

      console.log(
        `[VOICE STATS] ${member.user.tag} joined ${joinedChannel.name}`.cyan
      );
    }

    // 用戶離開語音頻道或切換頻道
    if (oldState.channelId && (!newState.channelId || oldState.channelId !== newState.channelId)) {
      const joinData = voiceJoinTimes.get(`${userId}-${guildId}`);

      if (joinData && joinData.channelId === oldState.channelId) {
        const leftAt = new Date();
        const joinedAt = joinData.joinedAt;
        const durationMs = leftAt.getTime() - joinedAt.getTime();
        const durationMinutes = Math.floor(durationMs / 1000 / 60);

        // 只記錄超過 1 分鐘的語音時長
        if (durationMinutes >= 1) {
          await voiceStatsCollection.insertOne({
            userId: userId,
            username: member.user.username,
            guildId: guildId,
            channelId: oldState.channelId,
            channelName: joinData.channelName,
            joinedAt: joinedAt,
            leftAt: leftAt,
            durationMinutes: durationMinutes,
            date: today,
          });

          console.log(
            `[VOICE STATS] ${member.user.tag} stayed in ${joinData.channelName} for ${durationMinutes} minutes`
              .green
          );
        }

        voiceJoinTimes.delete(`${userId}-${guildId}`);
      }
    }

    // 用戶切換到新頻道時更新加入時間
    if (oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId) {
      const movedChannel = newState.channel as VoiceBasedChannel;
      voiceJoinTimes.set(`${userId}-${guildId}`, {
        channelId: newState.channelId,
        channelName: movedChannel.name,
        joinedAt: new Date(),
      });

      console.log(
        `[VOICE STATS] ${member.user.tag} switched to ${movedChannel.name}`.cyan
      );
    }
  } catch (error) {
    console.log(`[ERROR] Voice stats tracking error:\n${error}`.red);
  }
}

export = voiceStats;
