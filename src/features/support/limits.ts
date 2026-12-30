// 冷卻與上限。計數放記憶體，重啟會歸零；AI 每日總量是費用上限，不是精確配額。
import { support } from "../../config";
import { consume } from "../../utils/rateLimiter";

const DAY_MS = 24 * 60 * 60 * 1000;

export type LimitResult =
  | { ok: true }
  | { ok: false; reason: "cooldown" | "daily"; retryAfterMs: number; notify: boolean };

export function takeQuestion(guildId: string, userId: string): LimitResult {
  const cooldownMs = support.cooldownSeconds * 1000;
  const take = (name: string, windowMs: number, max: number) =>
    consume(userId, `support:${name}:${guildId}`, { windowMs, max, global: false });
  const deny = (reason: "cooldown" | "daily", retryAfterMs: number): LimitResult => ({
    ok: false,
    reason,
    retryAfterMs,
    // 連續洗版時只提醒一次，不然提醒本身就在洗頻道
    notify: take("notice", cooldownMs, 1).allowed,
  });

  const cooldown = take("cooldown", cooldownMs, 1);
  if (!cooldown.allowed) return deny("cooldown", cooldown.retryAfterMs);
  const daily = take("daily", DAY_MS, support.dailyPerUser);
  if (!daily.allowed) return deny("daily", daily.retryAfterMs);
  return { ok: true };
}

export type AiPurpose = "question" | "ticket";

/** 標記提問與票務各有額度，提問用完時票務還能繼續整理回報。 */
export const takeAiCall = (guildId: string, purpose: AiPurpose): boolean =>
  consume(guildId, `support:ai:${purpose}`, {
    windowMs: DAY_MS,
    max: purpose === "ticket" ? support.ticket.dailyAiPerGuild : support.ai.dailyPerGuild,
    global: false,
  }).allowed;

export const takeTicketReply = (channelId: string): boolean =>
  consume(channelId, "support:ticket", {
    windowMs: DAY_MS,
    max: support.ticket.dailyRepliesPerTicket,
    global: false,
  }).allowed;
