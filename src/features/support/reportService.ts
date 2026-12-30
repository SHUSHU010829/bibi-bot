import type { Client } from "discord.js";
import { ObjectId } from "mongodb";

import { support } from "../../config";
import type { SupportReportDoc, SupportReportKind, SupportReportStatus } from "../../types/db";

const DAY_MS = 24 * 60 * 60 * 1000;

export type ReportDraft = Pick<SupportReportDoc, "title" | "summary"> & { kind: SupportReportKind };

/** 還沒結案的回報，舊的在前。 */
export const activeReports = (client: Client, guildId: string): Promise<SupportReportDoc[]> =>
  client.supportReportsCollection
    .find({ guildId, status: { $in: ["open", "accepted"] } })
    .sort({ createdAt: 1 })
    .toArray();

/**
 * 記下一筆回報。同一張單再補充就更新原本那筆；和別張單是同一個問題就併在一起，
 * 併入時保留原本的說明，只增加票務數量。
 */
export async function recordReport(
  client: Client,
  guildId: string,
  channelId: string,
  draft: ReportDraft,
  duplicateOf: SupportReportDoc | null,
): Promise<void> {
  const reports = client.supportReportsCollection;
  const now = new Date();
  const own = await reports.findOne({ guildId, "tickets.channelId": channelId, status: { $in: ["open", "accepted"] } });

  if (own) {
    // 整理失敗的原文不能蓋掉已經整理好的說明；多張單共用的說明也不能被其中一張改掉
    const keep = own.tickets.length > 1 || (draft.kind === "unsorted" && own.kind !== "unsorted");
    await reports.updateOne({ _id: own._id }, { $set: { ...(keep ? {} : draft), updatedAt: now } });
    return;
  }
  const ticket = { channelId, at: now };
  if (duplicateOf) {
    const merged = await reports.updateOne(
      { _id: duplicateOf._id, status: { $in: ["open", "accepted"] }, "tickets.channelId": { $ne: channelId } },
      { $push: { tickets: ticket }, $set: { updatedAt: now } },
    );
    if (merged.matchedCount) return;
  }
  await reports.insertOne({
    guildId,
    ...draft,
    status: "open",
    tickets: [ticket],
    createdAt: now,
    updatedAt: now,
  });
}

/** 今天要列進彙整的回報：還沒決定的，且上次彙整後有新增或更新。 */
export function needsDigest(reports: SupportReportDoc[]): boolean {
  return reports.some((r) => r.status === "open" && (!r.digestedAt || r.updatedAt > r.digestedAt));
}

export async function markDigested(client: Client, reports: SupportReportDoc[], at: Date) {
  await client.supportReportsCollection.updateMany(
    { _id: { $in: reports.map((r) => r._id!) } },
    { $set: { digestedAt: at } },
  );
}

export const findReport = (client: Client, id: string) =>
  ObjectId.isValid(id) ? client.supportReportsCollection.findOne({ _id: new ObjectId(id) }) : Promise.resolve(null);

export const NEXT_STATUS: Record<string, SupportReportStatus[]> = {
  open: ["accepted", "fixed", "declined"],
  accepted: ["fixed", "declined"],
};

/** 只在狀態還沒被別人改掉時更新，連點或兩位管理員同時按只會成功一次。 */
export async function decideReport(
  client: Client,
  report: SupportReportDoc,
  status: SupportReportStatus,
  decidedBy: string,
): Promise<boolean> {
  if (!NEXT_STATUS[report.status]?.includes(status)) return false;
  const now = new Date();
  const closed = status !== "accepted";
  const result = await client.supportReportsCollection.updateOne(
    { _id: report._id, status: report.status },
    {
      $set: {
        status,
        decidedBy,
        ...(closed && { expiresAt: new Date(now.getTime() + support.ticket.keepClosedDays * DAY_MS) }),
      },
    },
  );
  return result.modifiedCount === 1;
}
