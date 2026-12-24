import "colors";
import type { Client, GuildMember, User } from "discord.js";
import { DateTime } from "luxon";
import { coinSystem, bank, town } from "../../config";
import grantCoins = require("./grantCoins");
import { checkServerTenure } from "./eligibility";
import * as creditService from "../bank/creditService";
import { fireImmediateCheck as fireSuspiciousTransferCheck } from "./suspiciousTransferDetector";
import { requireIsoDate } from "../../utils/isoDate";
import { quotaKey, withUserLock } from "../../utils/userLock";
import { fields } from "../../types/mongo";
import type { CoinTransaction } from "../../types/db";

import type { APIUser } from "discord.js";
import type { MemberLike } from "../../utils/memberRoles";
// 玩家轉帳核心邏輯，/轉帳 指令與 /銀行 轉帳按鈕共用。回傳結構化結果，呈現交給呼叫端。

/** grantCoins 的回傳（`export =` 不能併 export 型別，所以在這裡用簽章取回來） */
type GrantResult = Awaited<ReturnType<typeof grantCoins>>;

/**
 * 轉帳額度上限：開信用分時走 creditService 算出的動態額度，否則走 config 的靜態值。
 * 直接取 getLimits 的回傳——錯誤卡片會印 tier / score，手抄一份會漏掉它們。
 */
export type TransferLimits = Awaited<ReturnType<typeof creditService.getLimits>>;

export interface TransferFeeConfig {
  feeRate?: number;
  feeRateHigh?: number;
  highFeeThreshold?: number;
}

export function computeFee(amount: number, cfg?: TransferFeeConfig | null): { fee: number; rate: number } {
  const baseRate = cfg?.feeRate ?? 0.02;
  const highRate = cfg?.feeRateHigh ?? 0.05;
  const threshold = cfg?.highFeeThreshold ?? 1000;
  const rate = amount > threshold ? highRate : baseRate;
  return { fee: Math.floor(amount * rate), rate };
}

function today(): string {
  const tz = coinSystem?.daily?.resetTimezone || "Asia/Taipei";
  return requireIsoDate(DateTime.now().setZone(tz));
}

// 被拒收 / 逾時 / 取消退回的轉帳（meta.refunded=true）不計入當日次數與額度。
async function todayCount(client: Client, userId: string, guildId: string): Promise<number> {
  if (!client.coinTransactionsCollection) return 0;
  return client.coinTransactionsCollection.countDocuments({
    userId,
    guildId,
    source: "transfer_out",
    date: today(),
    "meta.refunded": { $ne: true },
  });
}

async function todayOut(client: Client, userId: string, guildId: string): Promise<number> {
  if (!client.coinTransactionsCollection) return 0;
  const agg = await client.coinTransactionsCollection
    .aggregate<{ total: number }>([
      { $match: { userId, guildId, source: "transfer_out", date: today(), "meta.refunded": { $ne: true } } },
      { $group: { _id: null, total: { $sum: "$meta.amount" } } },
    ])
    .toArray();
  return agg[0]?.total || 0;
}

/** 委託酬金跟轉帳共用每日額度：今天發出、還沒退款的委託 */
async function todayCommission(client: Client, userId: string, guildId: string): Promise<number> {
  if (!town.commission.countsTowardTransferCap || !client.commissionsCollection) return 0;
  const tz = coinSystem?.daily?.resetTimezone || "Asia/Taipei";
  const agg = await client.commissionsCollection
    .aggregate<{ total: number }>([
      {
        $match: {
          requesterId: userId,
          guildId,
          status: { $in: ["open", "settling", "done"] },
          created_at: { $gte: DateTime.now().setZone(tz).startOf("day").toJSDate() },
        },
      },
      { $group: { _id: null, total: { $sum: "$reward" } } },
    ])
    .toArray();
  return agg[0]?.total || 0;
}

/** 今天用掉多少轉帳額度（commission 是其中委託酬金的部分） */
export async function dailyUsage(client: Client, userId: string, guildId: string) {
  const [out, commission] = await Promise.all([
    todayOut(client, userId, guildId),
    todayCommission(client, userId, guildId),
  ]);
  return { used: out + commission, commission };
}

export async function dailyCapFor(client: Client, userId: string, guildId: string, member?: MemberLike): Promise<number> {
  if (!bank?.credit?.enabled) return coinSystem?.transfer?.dailyCapPerSender ?? 20000;
  const limits = await creditService.getLimits(client, userId, guildId, member as GuildMember | null | undefined);
  return limits.dailyCap;
}

// 轉帳前的唯讀驗證：不動任何資料，回傳 { ok:true, ...ctx } 或 { ok:false, reason }。
// 供 /轉帳 建立待收邀請時先驗證，以及 performTransfer 實際執行前重跑一次。
/** 轉帳前驗證結果。失敗支的 reason 是字面值聯集，呼叫端才能按 reason 分支呈現。 */
export type PrecheckResult =
  | {
      ok: false;
      reason: "disabled_system" | "disabled_feature" | "no_db" | "no_member" | "bot" | "self";
    }
  | { ok: false; reason: "tenure_sender"; message: string }
  | { ok: false; reason: "range"; min: number; max: number; amount: number; limits: TransferLimits | null }
  | { ok: false; reason: "balance"; need: number; balance: number; amount: number; fee: number }
  | { ok: false; reason: "count"; countToday: number; dailyCount: number; limits: TransferLimits | null }
  | { ok: false; reason: "cap"; usedToday: number; commissionToday: number; dailyCap: number; amount: number }
  | { ok: false; reason: "tenure_recipient"; minDays: number; eligibleEpoch: number | undefined }
  | {
      ok: true;
      senderId: string;
      guildId: string;
      senderName: string;
      // 快取沒命中時 member.user 是 APIUser（id / username / avatar 都在，沒有方法）
      target: User | APIUser;
      note2: string;
      fee: number;
      feeRate: number;
      totalDeduct: number;
      balance: number;
      countToday: number;
      usedToday: number;
      dailyCap: number;
      dailyCount: number;
      creditEnabled: boolean | undefined;
    };

export async function precheckTransfer(
  client: Client,
  {
    senderMember,
    targetMember,
    amount,
    note,
  }: {
    senderMember: GuildMember;
    targetMember: MemberLike;
    amount: number;
    note?: string | null;
  },
): Promise<PrecheckResult> {
  const cfg = coinSystem?.transfer;
  if (!coinSystem?.enabled) return { ok: false, reason: "disabled_system" };
  if (!cfg?.enabled) return { ok: false, reason: "disabled_feature" };
  if (!client.userCoinsCollection || !client.coinTransactionsCollection) return { ok: false, reason: "no_db" };

  const senderId = senderMember.user.id;
  const guildId = senderMember.guild.id;
  const senderName = senderMember.displayName || senderMember.user.username;

  const tenure = checkServerTenure(senderMember);
  if (!tenure.ok) return { ok: false, reason: "tenure_sender", message: tenure.message };

  if (!targetMember) return { ok: false, reason: "no_member" };
  const target = targetMember.user;
  if (target.bot) return { ok: false, reason: "bot" };
  if (target.id === senderId) return { ok: false, reason: "self" };

  const note2 = (note || "").trim().slice(0, 80);

  const creditEnabled = bank?.credit?.enabled;
  const limits = creditEnabled ? await creditService.getLimits(client, senderId, guildId, senderMember) : null;
  const maxAmount = limits ? limits.transferMax : cfg.maxAmount ?? 20000;
  const dailyCap = limits ? limits.dailyCap : cfg.dailyCapPerSender ?? 20000;
  const dailyCount = limits ? limits.dailyCount : cfg.dailyCountFallback ?? 5;
  const minAmount = cfg.minAmount ?? 10;

  if (!(amount >= minAmount) || amount > maxAmount) {
    return { ok: false, reason: "range", min: minAmount, max: maxAmount, amount, limits };
  }

  const before = await client.userCoinsCollection.findOne({ userId: senderId, guildId });
  const balance = before?.totalCoins || 0;
  const { fee, rate: feeRate } = computeFee(amount, cfg);
  const totalDeduct = amount + fee;
  if (balance < totalDeduct) return { ok: false, reason: "balance", need: totalDeduct, balance, amount, fee };

  const countToday = await todayCount(client, senderId, guildId);
  if (countToday >= dailyCount) return { ok: false, reason: "count", countToday, dailyCount, limits };

  const { used: usedToday, commission: commissionToday } = await dailyUsage(client, senderId, guildId);
  if (usedToday + amount > dailyCap) {
    return { ok: false, reason: "cap", usedToday, commissionToday, dailyCap, amount };
  }

  const recipientTenure = checkServerTenure(targetMember);
  if (!recipientTenure.ok) {
    return {
      ok: false,
      reason: "tenure_recipient",
      minDays: recipientTenure.minDays,
      // 查不到入伺時間（no_join_data）時沒有 eligibleEpoch
      eligibleEpoch:
        "eligibleEpoch" in recipientTenure ? recipientTenure.eligibleEpoch : undefined,
    };
  }

  return {
    ok: true,
    senderId,
    guildId,
    senderName,
    target,
    note2,
    fee,
    feeRate,
    totalDeduct,
    balance,
    countToday,
    usedToday,
    dailyCap,
    dailyCount,
    creditEnabled,
  };
}

/** 託管結果。失敗時沿用 precheck 的失敗支，另加兩個託管階段自己的失敗原因。 */
export type HoldResult =
  | Extract<PrecheckResult, { ok: false }>
  | { ok: false; reason: "debit" | "fee_debit" }
  | {
      ok: true;
      transferId: string;
      senderId: string;
      guildId: string;
      senderName: string;
      targetId: string;
      amount: number;
      fee: number;
      feeRate: number;
      note: string;
      senderAfter: number;
      usedTodayAfter: number;
      dailyCap: number;
      countAfter: number;
      dailyCount: number;
    };

// 託管：扣寄件方本金 + 手續費（先託管，尚未撥給收款人）。
// 用於 /轉帳 建立待收邀請時先扣款；收款人按「收下」才 deliverTransfer，
// 拒收 / 逾時則 refundTransfer 退回本金 + 手續費。
export async function holdTransfer(client: Client, input: HoldInput): Promise<HoldResult> {
  const { guild, user } = input.senderMember;
  return withUserLock(quotaKey(guild.id, user.id), () => hold(client, input));
}

interface HoldInput {
  senderMember: GuildMember;
  targetMember: MemberLike;
  amount: number;
  note?: string | null;
}

async function hold(client: Client, { senderMember, targetMember, amount, note }: HoldInput): Promise<HoldResult> {
  const pre = await precheckTransfer(client, { senderMember, targetMember, amount, note });
  if (!pre.ok) return pre;

  const {
    senderId,
    guildId,
    senderName,
    target,
    note2,
    fee,
    feeRate,
    totalDeduct,
    balance,
    countToday,
    usedToday,
    dailyCap,
    dailyCount,
  } = pre;

  const transferId = `xfer-${DateTime.now().toMillis()}-${senderId}-${target.id}`;

  const debit = await grantCoins(client, {
    userId: senderId,
    guildId,
    username: senderName,
    avatarHash: senderMember.user.avatar,
    amount: -amount,
    source: "transfer_out",
    member: senderMember,
    meta: { transferId, counterparty: target.id, amount, fee, note: note2 || null, held: true },
  });
  if (!debit) return { ok: false, reason: "debit" };

  let feeDebit: GrantResult = null;
  if (fee > 0) {
    feeDebit = await grantCoins(client, {
      userId: senderId,
      guildId,
      username: senderName,
      avatarHash: senderMember.user.avatar,
      amount: -fee,
      source: "transfer_fee",
      member: senderMember,
      meta: { transferId, counterparty: target.id, amount, feeRate, held: true },
    });
    if (!feeDebit) {
      await grantCoins(client, {
        userId: senderId,
        guildId,
        username: senderName,
        amount,
        source: "admin",
        meta: { reason: `transfer fee debit failed: ${transferId}`, operatorId: "system" },
      }).catch(() => {});
      return { ok: false, reason: "fee_debit" };
    }
  }

  return {
    ok: true,
    transferId,
    senderId,
    guildId,
    senderName,
    targetId: target.id,
    amount,
    fee,
    feeRate,
    note: note2,
    senderAfter: feeDebit?.doc?.totalCoins ?? debit.doc?.totalCoins ?? balance - totalDeduct,
    usedTodayAfter: usedToday + amount,
    dailyCap,
    countAfter: countToday + 1,
    dailyCount,
  };
}

// 撥款給收款人（收下時呼叫）。回傳 { ok, recipientAfter }。
// 洗幣偵測與轉帳信用分都掛在這裡而不是託管時：託管只是把錢凍住，收款人拒收 / 逾時就會整筆退回，
// 那種金流從未成立，在託管時就告警會讓拒收方無辜被扣信用分。
export async function deliverTransfer(
  client: Client,
  {
    targetUser,
    targetMember,
    guildId,
    senderId,
    amount,
    note,
    transferId,
  }: {
    targetUser: User;
    targetMember: MemberLike;
    guildId: string;
    senderId: string;
    amount: number;
    note?: string | null;
    transferId?: string;
  },
): Promise<{ ok: false } | { ok: true; recipientAfter: number | undefined }> {
  const credit = await grantCoins(client, {
    userId: targetUser.id,
    guildId,
    username: targetUser.username,
    avatarHash: targetUser.avatar,
    amount,
    source: "transfer_in",
    member: targetMember,
    meta: { transferId, counterparty: senderId, amount, note: note || null },
  });
  if (!credit) return { ok: false };

  if (transferId && client.coinTransactionsCollection) {
    await client.coinTransactionsCollection
      .updateMany(
        { userId: senderId, guildId, "meta.transferId": transferId, source: { $in: ["transfer_out", "transfer_fee"] } },
        { $unset: { "meta.held": "" } }
      )
      .catch(() => {});
  }

  fireSuspiciousTransferCheck(client, { guildId, senderId, recipientId: targetUser.id });
  if (bank?.credit?.enabled) {
    creditService.award(client, senderId, guildId, "transfer_complete").catch(() => {});
  }

  return { ok: true, recipientAfter: credit.doc?.totalCoins };
}

// 退回託管的本金 + 手續費（拒收 / 逾時 / 撥款失敗時呼叫）。回傳 { ok, senderAfter }。
// 同時把當初託管的 transfer_out / transfer_fee 紀錄標記 refunded，讓當日次數 / 額度不計入。
export async function refundTransfer(
  client: Client,
  {
    senderId,
    guildId,
    senderName,
    member,
    amount,
    fee,
    transferId,
    reason,
  }: {
    senderId: string;
    guildId: string;
    senderName: string;
    member?: GuildMember | null;
    amount: number;
    fee?: number;
    transferId?: string;
    reason?: string;
  },
): Promise<{ ok: false } | { ok: true; senderAfter: number | undefined }> {
  const refund = await grantCoins(client, {
    userId: senderId,
    guildId,
    username: senderName,
    member,
    amount: amount + (fee || 0),
    source: "transfer_refund",
    meta: { transferId, amount, fee: fee || 0, reason: reason || "refund" },
  });
  if (!refund) return { ok: false };

  if (transferId && client.coinTransactionsCollection) {
    await client.coinTransactionsCollection
      .updateMany(
        { userId: senderId, guildId, "meta.transferId": transferId, source: { $in: ["transfer_out", "transfer_fee"] } },
        { $set: { "meta.refunded": true } }
      )
      .catch(() => {});
  }
  return { ok: true, senderAfter: refund.doc?.totalCoins };
}

/** 立即轉帳的結果。credit_fail = 託管成功但撥款失敗（已自動退款）。 */
export type PerformResult =
  | Extract<HoldResult, { ok: false }>
  | { ok: false; reason: "credit_fail" }
  | {
      ok: true;
      targetId: string;
      amount: number;
      fee: number;
      feeRate: number;
      note: string;
      senderAfter: number;
      usedTodayAfter: number;
      dailyCap: number;
      countAfter: number;
      dailyCount: number;
    };

// 立即轉帳（託管 + 立刻撥款）。/銀行 快速轉帳仍走這條；撥款失敗自動退款。
export async function performTransfer(
  client: Client,
  {
    senderMember,
    targetMember,
    amount,
    note,
  }: {
    senderMember: GuildMember;
    targetMember: GuildMember;
    amount: number;
    note?: string | null;
  },
): Promise<PerformResult> {
  const held = await holdTransfer(client, { senderMember, targetMember, amount, note });
  if (!held.ok) return held;

  const delivered = await deliverTransfer(client, {
    targetUser: targetMember.user,
    targetMember,
    guildId: held.guildId,
    senderId: held.senderId,
    amount: held.amount,
    note: held.note,
    transferId: held.transferId,
  });
  if (!delivered.ok) {
    await refundTransfer(client, {
      senderId: held.senderId,
      guildId: held.guildId,
      senderName: held.senderName,
      member: senderMember,
      amount: held.amount,
      fee: held.fee,
      transferId: held.transferId,
      reason: "deliver_failed",
    }).catch(() => {});
    return { ok: false, reason: "credit_fail" };
  }

  return {
    ok: true,
    targetId: held.targetId,
    amount: held.amount,
    fee: held.fee,
    feeRate: held.feeRate,
    note: held.note,
    senderAfter: held.senderAfter,
    usedTodayAfter: held.usedTodayAfter,
    dailyCap: held.dailyCap,
    countAfter: held.countAfter,
    dailyCount: held.dailyCount,
  };
}

