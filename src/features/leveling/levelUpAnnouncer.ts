import { AttachmentBuilder } from "discord.js";
import type { Client, GuildMember, SendableChannels } from "discord.js";
import { levelSystem } from "../../config";
import type { LevelUpAnnounceOpts } from "./types";
import generateLevelUpCard = require("../../utils/generateLevelUpCard");
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

let cardErrorCount = 0;

type CardErrorKind = "abort" | "font" | "render" | "other";

function classifyCardError(err: unknown): CardErrorKind {
  const msg = (err as Error)?.message || String(err);
  if (/abort|timeout|ECONNABORTED|ETIMEDOUT/i.test(msg)) return "abort";
  if (/font|woff|ENOENT.*\.woff/i.test(msg)) return "font";
  if (/satori|resvg|render|svg/i.test(msg)) return "render";
  return "other";
}

const CARD_RENDER_TIMEOUT_MS = 4000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error("level up card render timeout") as Error & {
        code?: string;
      };
      err.code = "RENDER_TIMEOUT";
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 升級公告策略：
 *   1. 不是 milestone（5/10/20...）→ 完全不公告，避免洗版
 *   2. milestone:
 *      - 有設升級通知頻道 → 一律送該頻道
 *      - 沒設 → 送觸發升級的當下頻道（messageXp 才有 channel；voice tick 沒有就不公告）
 */
async function announceLevelUp(
  client: Client,
  opts: LevelUpAnnounceOpts,
): Promise<void> {
  const cfg = levelSystem?.levelUpAnnouncement;
  if (!cfg?.enabled) return;

  const { afterLevel, beforeLevel, member, after, channel, newBadges } = opts;
  const milestones = cfg.milestones || [];
  const crossedMilestone = milestones.some(
    (m) => m > beforeLevel && m <= afterLevel
  );
  if (!crossedMilestone) return;

  let targetChannel: SendableChannels | null = null;
  const channelId = guildChannelId(opts.guildId, "levelUp");
  if (channelId) {
    targetChannel = (client.channels.cache.get(channelId) ??
      null) as SendableChannels | null;
  }
  if (!targetChannel && channel) {
    targetChannel = channel;
  }
  const fallbackId = guildChannelId(opts.guildId, "levelUpFallback");
  if (!targetChannel && fallbackId) {
    targetChannel = (client.channels.cache.get(fallbackId) ??
      null) as SendableChannels | null;
  }
  if (!targetChannel) return;

  const badgeSuffix =
    Array.isArray(newBadges) && newBadges.length > 0
      ? `\n🎉 解鎖新徽章：${newBadges.map((b) => `${b.emoji} **${b.name}**`).join("、")}`
      : "";

  try {
    const username =
      (member as GuildMember)?.displayName || after.username || "Someone";
    // 用 member.user.id 而不是 member.id：快取沒命中時 interaction.member 是
    // APIInteractionGuildMember，它沒有頂層 id，舊寫法會公告成 `<@undefined>`。
    const mention = member?.user?.id ? `<@${member.user.id}>` : username;

    if (cfg.useCard !== false) {
      try {
        const buf = await withTimeout(
          generateLevelUpCard({
            username,
            avatarUrl: (member as GuildMember)?.user?.displayAvatarURL?.({
              extension: "png",
              size: 256,
            }),
            beforeLevel,
            afterLevel,
            totalXp: after.totalXp || 0,
          }),
          CARD_RENDER_TIMEOUT_MS,
        );
        const attachment = new AttachmentBuilder(buf, {
          name: `levelup-${afterLevel}.png`,
        });
        await targetChannel.send({
          content: `🎉 ${mention} 升到 **Lv.${afterLevel}** 啦！${badgeSuffix}`,
          files: [attachment],
        });
        return;
      } catch (e) {
        const cardError = e as Error;
        cardErrorCount += 1;
        const kind = classifyCardError(cardError);
        if (kind === "font") {
          logger.error(
            `level up card font load failed (count=${cardErrorCount}): ${cardError.message}`);
        } else if (kind === "render") {
          logger.error(
            `level up card satori/resvg render failed (count=${cardErrorCount}): ${cardError.message}\n${cardError.stack || ""}`);
        } else if (kind === "abort") {
          logger.warn(
            `level up card render aborted/timeout (count=${cardErrorCount}), fallback to text: ${cardError.message}`);
        } else {
          logger.warn(
            `level up card render failed, fallback to text: ${cardError.message}`);
        }
      }
    }

    await targetChannel.send(
      `🎉 ${mention} 從 Lv.${beforeLevel} 升到 **Lv.${afterLevel}** 啦！${badgeSuffix}`
    );
  } catch (e) {
    logger.error(`levelUpAnnouncer send: ${e}`);
  }
}

export = announceLevelUp;
