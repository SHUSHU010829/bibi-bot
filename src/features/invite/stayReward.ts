// 開鎮後的邀請獎勵：朋友留下來、真的有活動才分兩期發。開鎮前的規則在 rewardFormula.ts。
import { DateTime } from "luxon";
import { inviteSystem } from "../../config";
import type { Client } from "discord.js";
import type { InviteRecordDoc } from "../../types/db";
import { def } from "../gameTitles/gameTitleService";

const DAY_MS = 86400000;
const cfg = inviteSystem.stay;

const titleName = (id: string) => def(id)!.name;

export type InviteStage = "first" | "second";

/** 現在該發哪一期。hasAction：活躍的日子裡至少一天不只是說話。 */
export function dueStage(
  record: Pick<InviteRecordDoc, "joinedAt" | "firstPaidAt" | "secondPaidAt">,
  { activeDays, hasAction, now = Date.now() }: { activeDays: number; hasAction: boolean; now?: number },
): InviteStage | null {
  if (!hasAction || record.secondPaidAt) return null;
  const days = (now - record.joinedAt.getTime()) / DAY_MS;
  if (!record.firstPaidAt) {
    return days >= cfg.firstDays && activeDays >= cfg.firstActiveDays ? "first" : null;
  }
  return days >= cfg.secondDays && activeDays >= cfg.secondActiveDays ? "second" : null;
}

/** 朋友離開時要從邀請人收回多少 */
export function clawbackAmount(record: InviteRecordDoc, now = Date.now()): number {
  if (record.plan === 2) return record.secondPaidAt ? 0 : record.rewardGranted;
  const days = (now - record.joinedAt.getTime()) / DAY_MS;
  return days > inviteSystem.clawbackDays ? 0 : Math.max(0, Math.floor(record.rewardGranted || 0));
}

export const monthStart = () => DateTime.now().setZone(inviteSystem.dailyResetTimezone).startOf("month").toJSDate();

/** 這個月已經有幾位朋友達標並發了第一期 */
export const countPaidThisMonth = (client: Client, guildId: string, inviterId: string) =>
  client.inviteRecordsCollection.countDocuments({ guildId, inviterId, firstPaidAt: { $gte: monthStart() } });

/** /邀請 的規則與進度：[內文, 小字] */
export async function stayRewardLines(client: Client, guildId: string, inviterId: string): Promise<[string, string]> {
  const tracking = {
    guildId,
    inviterId,
    plan: 2 as const,
    status: "active" as const,
    joinedAt: { $gte: new Date(Date.now() - cfg.trackDays * DAY_MS) },
  };
  const [waitingFirst, waitingSecond, paid] = await Promise.all([
    client.inviteRecordsCollection.countDocuments({ ...tracking, firstPaidAt: { $exists: false } }),
    client.inviteRecordsCollection.countDocuments({
      ...tracking,
      firstPaidAt: { $exists: true },
      secondPaidAt: { $exists: false },
    }),
    countPaidThisMonth(client, guildId, inviterId),
  ]);
  const n = (v: number) => v.toLocaleString();
  return [
    [
      "**🎯 朋友留下來就有獎**",
      `待滿 ${cfg.firstDays} 天、${cfg.firstActiveDays} 天有活動：你 +${n(cfg.firstReward)}，朋友 +${n(cfg.inviteeBonus)}（等待中 ${waitingFirst} 人）`,
      `　再加：你拿稱號「${titleName(cfg.inviterTitle)}」和限定名字顏色 ${cfg.color.days} 天，朋友拿稱號「${titleName(cfg.inviteeTitle)}」`,
      `　之後一起打完一次接力遠征：各拿行動力補給 ×${cfg.partnerSupplies}（你每月最多 ${cfg.partnerMonthlyMax} 次）`,
      `待滿 ${cfg.secondDays} 天、${cfg.secondActiveDays} 天有活動：你再 +${n(cfg.secondReward)}（等待中 ${waitingSecond} 人）`,
      "",
      `**🗓️ 這個月發過第一筆**\n${paid} / ${cfg.monthlyMax} 位${paid >= cfg.monthlyMax ? "，其他人留到下個月發" : ""}`,
    ].join("\n"),
    `有活動＝那天說過話、出勤或參加鎮口怪事，而且至少一天不只是說話。朋友的 Discord 帳號要滿 ${cfg.minAccountAgeDays} 天，${cfg.trackDays} 天內沒達標就不發；領第二筆前朋友離開，會收回第一筆。`,
  ];
}
