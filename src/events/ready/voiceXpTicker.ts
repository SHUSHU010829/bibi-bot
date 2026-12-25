import { registerCron } from "../../utils/cronRegistry";
import { levelSystem, coinSystem, questSystem } from "../../config";
import { isVoiceXpEligible } from "../../utils/xpGuards";
import grantXp = require("../../features/leveling/grantXp");
import grantCoins = require("../../features/economy/grantCoins");
import * as voiceSessionStore from "../../utils/voiceSessionStore";
import * as questService from "../../features/quests/questService";
import notifyQuestClaim = require("../../features/quests/notifyQuestClaim");
import type { Client, VoiceBasedChannel } from "discord.js";
import type { VoiceXpSession } from "../../types/client";
import { isModuleEnabled } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

async function tickVoiceXp(client: Client) {
  if (!client.userLevelsCollection) return { ticks: 0 };
  if (!client.voiceXpSessions || client.voiceXpSessions.size === 0) {
    return { ticks: 0 };
  }

  const cfg = levelSystem.voice;

  // 先按 guild 分組，每個 guild 一次 fetch 全部 user，避免每個 session 各 round-trip 一次
  const sessionsByGuild = new Map<string, { key: string; session: VoiceXpSession }[]>();
  for (const [key, sessionCached] of client.voiceXpSessions) {
    let session = sessionCached;
    if (!session) {
      const [userId, guildId] = key.split("-");
      const fromDb = await voiceSessionStore.get(client, userId, guildId);
      if (!fromDb) continue;
      session = fromDb;
    }
    if (!sessionsByGuild.has(session.guildId)) {
      sessionsByGuild.set(session.guildId, []);
    }
    sessionsByGuild.get(session.guildId)!.push({ key, session });
  }

  for (const [guildId, guildSessions] of sessionsByGuild) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    const userIds = guildSessions.map((s) => s.session.userId);
    await guild.members.fetch({ user: userIds }).catch(() => null);
  }

  let ticks = 0;
  for (const [guildId, guildSessions] of sessionsByGuild) {
    if (!isModuleEnabled(guildId, "economy")) continue;
    for (const { key, session } of guildSessions) {
      try {
        const guild = client.guilds.cache.get(session.guildId);
        if (!guild) continue;
        const member = guild.members.cache.get(session.userId);
        if (!member) continue;

        const currentChannelId =
          member.voice.channelId || session.channelId;
        // session 只會記語音頻道，成員也確實在裡面
        const channel = currentChannelId
          ? (guild.channels.cache.get(currentChannelId) as VoiceBasedChannel | undefined)
          : undefined;
        if (!channel) continue;

        if (!isVoiceXpEligible(member, channel, cfg)) continue;

        await grantXp(client, {
          userId: session.userId,
          guildId: session.guildId,
          username: member.user.username || session.username,
          avatarHash: member.user.avatar,
          amount: cfg.xpPerMinute,
          source: "voice",
          counterField: "xpFromVoice",
          incrementVoiceMinutes: 1,
          meta: { channelId: currentChannelId },
          channel: null,
          member,
        });
        ticks += 1;

        // 語音任務：每分鐘 +1 進度（incrementProgress 內部已 cap 在 target）
        if (questSystem?.enabled && client.questProgressCollection) {
          const claimCtx = {
            member,
            username: member.user.username || session.username,
          };
          const notifyCtx = { user: member.user, userId: session.userId, guildId: session.guildId };
          questService
            .incrementProgress(client, session.userId, session.guildId, "daily_voice_30", 1, claimCtx)
            .then((res) => {
              if (res?.autoClaimed) {
                notifyQuestClaim(client, notifyCtx, res.autoClaimed).catch(() => {});
              }
            })
            .catch((e) => logger.error(`quest voice_30: ${e}`));
          questService
            .incrementProgress(client, session.userId, session.guildId, "daily_voice_60", 1, claimCtx)
            .then((res) => {
              if (res?.autoClaimed) {
                notifyQuestClaim(client, notifyCtx, res.autoClaimed).catch(() => {});
              }
            })
            .catch((e) => logger.error(`quest voice_60: ${e}`));
        }

        // 語音金幣：每 N 分鐘給 1（由 minute-of-session 判斷）
        if (coinSystem?.enabled && client.userCoinsCollection) {
          const tickMinutes = coinSystem.voice?.tickMinutes ?? 2;
          const coinsPerTick = coinSystem.voice?.coinsPerTick ?? 1;
          const elapsedMin = Math.floor(
            (Date.now() - (session.joinedAt || Date.now())) / 60000
          );
          if (
            tickMinutes > 0 &&
            coinsPerTick > 0 &&
            elapsedMin > 0 &&
            elapsedMin % tickMinutes === 0
          ) {
            await grantCoins(client, {
              userId: session.userId,
              guildId: session.guildId,
              username: member.user.username || session.username,
              avatarHash: member.user.avatar,
              amount: coinsPerTick,
              source: "voice",
              meta: { channelId: currentChannelId },
              member,
            });
          }
        }
      } catch (error) {
        logger.error(`voiceXp tick (${key}):\n${error}`);
      }
    }
  }
  return { ticks, sessions: client.voiceXpSessions.size };
}

async function voiceXpTicker(client: Client) {
  if (!levelSystem?.enabled) return;
  if (!client.voiceXpSessions) client.voiceXpSessions = new Map();

  // 1) 把 DB 裡已存在的 session 載回 in-memory cache（重啟前的紀錄）
  try {
    const dbSessions = await voiceSessionStore.findAll(client);
    for (const s of dbSessions) {
      const key = voiceSessionStore.key(s.userId, s.guildId);
      client.voiceXpSessions.set(key, {
        userId: s.userId,
        guildId: s.guildId,
        channelId: s.channelId,
        joinedAt: s.joinedAt || Date.now(),
        username: s.username,
      });
    }
    if (dbSessions.length > 0) {
      logger.debug(`[SYSTEM] voiceXpTicker 從 DB 還原 ${dbSessions.length} 筆 session`);
    }
  } catch (e) {
    logger.warn(`voiceXpTicker 從 DB 還原失敗: ${e}`);
  }

  // 2) sweep 目前語音中的人（保留已有 session 的 joinedAt，新進來的才寫 now）
  try {
    const seen = new Set();
    for (const [, guild] of client.guilds.cache) {
      for (const [, channel] of guild.channels.cache) {
        if (!channel.isVoiceBased?.()) continue;
        for (const [, member] of channel.members) {
          if (member.user.bot) continue;
          const key = voiceSessionStore.key(member.id, guild.id);
          seen.add(key);
          const existing = client.voiceXpSessions.get(key);
          const joinedAt = existing?.joinedAt || Date.now();
          const session = {
            userId: member.id,
            guildId: guild.id,
            channelId: channel.id,
            joinedAt,
            username: member.user.username,
          };
          client.voiceXpSessions.set(key, session);
          voiceSessionStore.upsert(client, session).catch(() => {});
        }
      }
    }

    // 不在線上但 DB / cache 還有紀錄的人 → 已離開但 voiceStateUpdate 沒抓到，清掉
    for (const key of [...client.voiceXpSessions.keys()]) {
      if (!seen.has(key)) {
        const s = client.voiceXpSessions.get(key);
        client.voiceXpSessions.delete(key);
        if (s) {
          voiceSessionStore.remove(client, s.userId, s.guildId).catch(() => {});
        }
      }
    }
  } catch (e) {
    logger.warn(`voiceXpTicker initial sweep: ${e}`);
  }

  registerCron(client, {
    name: "voice.xpTicker",
    label: "語音 XP 計數",
    schedule: "* * * * *",
    timezone: "Asia/Taipei",
    runner: () => tickVoiceXp(client),
  });

  // 提醒：levelSystem.enabled 為 true 但沒設任何升級公告 channel 時 warn 一次
  const ann = levelSystem.levelUpAnnouncement;
  if (ann?.enabled && !ann.channelId && !ann.fallbackChannelId) {
    logger.warn(
      `levelUpAnnouncement 沒有設 channelId / fallbackChannelId，語音/反應升級時會找不到公告頻道`);
  }
}

export = voiceXpTicker;
