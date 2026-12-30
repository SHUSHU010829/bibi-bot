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
 * 記下一筆回報。每張單的最新說明一定會留下來：
 * - 這張單自己的回報：直接更新。
 * - 和別張單共用的回報，或這次 AI 沒整理成功：存成這張單的補充。
 * - 換成不同的問題：另開一筆。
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
  const active = { status: { $in: ["open", "accepted"] as SupportReportStatus[] } };
  const own = await reports.find({ guildId, "tickets.channelId": channelId, ...active }).sort({ createdAt: -1 }).toArray();
  const alone = own.find((r) => r.tickets.length === 1);
  const addNote = (report: SupportReportDoc) =>
    reports.updateOne(
      { _id: report._id, "tickets.channelId": channelId, ...active },
      { $set: { "tickets.$.note": draft.summary, updatedAt: now } },
    );

  if (draft.kind === "unsorted" && own.length) {
    await (alone?.kind === "unsorted"
      ? reports.updateOne({ _id: alone._id }, { $set: { ...draft, updatedAt: now } })
      : addNote(alone ?? own[0]));
    return;
  }

  const target = duplicateOf && !duplicateOf._id!.equals(alone?._id ?? "") ? duplicateOf : null;
  if (target) {
    const joined = own.some((r) => r._id!.equals(target._id!));
    const { matchedCount } = joined
      ? await addNote(target)
      : await reports.updateOne(
          { _id: target._id, "tickets.channelId": { $ne: channelId }, ...active },
          { $push: { tickets: { channelId, at: now, note: draft.summary } }, $set: { updatedAt: now } },
        );
    if (matchedCount) {
      // 之前沒整理成功的原文已經併過去了
      if (alone?.kind === "unsorted") await reports.deleteOne({ _id: alone._id });
      return;
    }
  }
  if (alone) {
    await reports.updateOne(
      { _id: alone._id },
      { $set: { ...draft, updatedAt: now }, $unset: { "tickets.0.note": "" } },
    );
    return;
  }
  await reports.insertOne({
    guildId,
    ...draft,
    status: "open",
    tickets: [{ channelId, at: now }],
    createdAt: now,
    updatedAt: now,
  });
}

/** 上次彙整後有新增或補充才需要再送一次。 */
export function needsDigest(reports: SupportReportDoc[]): boolean {
  return reports.some((r) => !r.digestedAt || r.updatedAt > r.digestedAt);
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
