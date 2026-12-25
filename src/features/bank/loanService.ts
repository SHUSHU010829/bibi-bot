import "colors";
import crypto from "crypto";
import type { Client, GuildMember } from "discord.js";
import type { Filter } from "mongodb";
import { bank } from "../../config";
import grantCoins from "../economy/grantCoins";
import * as creditService from "./creditService";
import type { LoanDoc } from "../../types/db";
import { isModuleEnabled } from "../guildSettings/service";

// 貸款：憑信用分額度借款，到期一次還本息。逾期每日加罰並扣信用分，
// 超過寬限天數視為違約（大幅扣信用分、封鎖新貸款直到還清）。

interface LoanConfig {
  enabled?: boolean;
  maxActivePerUser?: number;
  minAmount?: number;
  interestRate?: number;
  termDays?: number;
  overdueDailyPenaltyRate?: number;
  defaultAfterDays?: number;
  blockNewOnDefault?: boolean;
  freezeWithdrawOnOverdue?: boolean;
  creditMinHoldDays?: number;
  /** 準時還清的信用分獎勵，依本金級距 */
  creditByPrincipal?: { min: number; credit: number }[];
}

// JSON 推論出來是逐條的 literal union，在這裡 cast 一次。
function cfg(): LoanConfig {
  return (bank?.loan || {}) as unknown as LoanConfig;
}

// 準時還清的信用分獎勵：持有未滿最短天數（防即借即還刷分）不給分；
// 給分金額依貸款本金級距換算（大額借款＝更高利息成本，才給較高信用分）。
function repayCredit(loan: LoanDoc): number {
  const c = cfg();
  const heldDays = (Date.now() - new Date(loan.disbursedAt).getTime()) / 86400000;
  if (heldDays < (c.creditMinHoldDays ?? 0)) return 0;
  const tiers = [...(c.creditByPrincipal || [])].sort((a, b) => a.min - b.min);
  let credit = 0;
  for (const t of tiers) {
    if (loan.principal >= t.min) credit = t.credit;
  }
  return credit;
}

async function listActive(client: Client, userId: string, guildId: string) {
  return client.loansCollection
    .find({ userId, guildId, status: { $in: ["active", "defaulted"] } })
    .sort({ dueAt: 1 })
    .toArray();
}

async function hasDefault(client: Client, userId: string, guildId: string): Promise<boolean> {
  const n = await client.loansCollection.countDocuments({ userId, guildId, status: "defaulted" });
  return n > 0;
}

// 逾期（已過期未還）或已違約的貸款 → 用來凍結提領。回傳 { loanId, outstanding, defaulted } 或 null。
async function repaymentBlock(
  client: Client,
  userId: string,
  guildId: string,
): Promise<{ loanId: string; outstanding: number; defaulted: boolean } | null> {
  if (!cfg().freezeWithdrawOnOverdue) return null;
  const col = client.loansCollection;
  if (!col) return null;
  const loan = await col.findOne(
    {
      userId,
      guildId,
      $or: [{ status: "defaulted" }, { status: "active", dueAt: { $lt: new Date() } }],
    },
    { sort: { dueAt: 1 } },
  );
  if (!loan) return null;
  return {
    loanId: loan.loanId,
    outstanding: loan.dueAmount - (loan.paid || 0),
    defaulted: loan.status === "defaulted",
  };
}

async function take(
  client: Client,
  {
    userId,
    guildId,
    member,
    username,
    avatarHash,
    amount,
  }: {
    userId: string;
    guildId: string;
    member?: GuildMember | null;
    username?: string;
    avatarHash?: string | null;
    amount: number;
  },
) {
  const c = cfg();
  if (!c.enabled) return { ok: false as const, reason: "disabled" as const };
  const minAmount = c.minAmount ?? 1000;
  if (amount < minAmount) return { ok: false as const, reason: "min" as const, minAmount };

  const limits = await creditService.getLimits(client, userId, guildId, member);
  const loanCap = limits.loanCap || 0;
  if (loanCap <= 0) return { ok: false as const, reason: "tier" as const, tier: limits.tier, next: limits.next };
  if (amount > loanCap) return { ok: false as const, reason: "cap" as const, loanCap, tier: limits.tier };

  if (c.blockNewOnDefault && (await hasDefault(client, userId, guildId))) {
    return { ok: false as const, reason: "default_block" as const };
  }

  const active = await client.loansCollection.countDocuments({
    userId,
    guildId,
    status: { $in: ["active", "defaulted"] },
  });
  const maxActive = c.maxActivePerUser ?? 1;
  if (active >= maxActive) return { ok: false as const, reason: "active" as const, maxActive, active };

  const rate = c.interestRate ?? 0.1;
  const termDays = c.termDays ?? 7;
  const interest = Math.floor(amount * rate);
  const dueAmount = amount + interest;
  const now = new Date();
  const dueAt = new Date(now.getTime() + termDays * 86400000);
  const loanId = `loan_${crypto.randomBytes(4).toString("hex")}`;

  const credit = await grantCoins(client, {
    userId,
    guildId,
    username,
    avatarHash,
    amount,
    source: "loan_out",
    member,
    meta: { loanId, dueAmount, rate },
  });
  if (!credit) return { ok: false as const, reason: "disburse" as const };

  await client.loansCollection.insertOne({
    loanId,
    userId,
    guildId,
    principal: amount,
    interest,
    interestRate: rate,
    dueAmount,
    paid: 0,
    overdueDays: 0,
    status: "active",
    disbursedAt: now,
    dueAt,
  });

  return { ok: true as const, loanId, amount, interest, dueAmount, dueAt, walletAfter: credit.doc?.totalCoins };
}

async function repay(
  client: Client,
  {
    userId,
    guildId,
    member,
    username,
    avatarHash,
    loanId,
    amount,
  }: {
    userId: string;
    guildId: string;
    member?: GuildMember | null;
    username?: string;
    avatarHash?: string | null;
    loanId?: string;
    amount?: number;
  },
) {
  const query: Filter<LoanDoc> = {
    userId,
    guildId,
    status: { $in: ["active", "defaulted"] },
  };
  if (loanId) query.loanId = loanId;
  const loan = await client.loansCollection.findOne(query, { sort: { dueAt: 1 } });
  if (!loan) return { ok: false as const, reason: "notfound" as const };

  const outstanding = loan.dueAmount - (loan.paid || 0);
  const pay = amount && amount > 0 ? Math.min(amount, outstanding) : outstanding;
  if (pay <= 0) return { ok: false as const, reason: "settled" as const };

  const before = await client.userCoinsCollection.findOne({ userId, guildId });
  const wallet = before?.totalCoins || 0;
  if (wallet < pay) return { ok: false as const, reason: "wallet" as const, wallet, outstanding, loan };

  const debit = await grantCoins(client, {
    userId,
    guildId,
    username,
    avatarHash,
    amount: -pay,
    source: "loan_repay",
    member,
    meta: { loanId: loan.loanId, pay },
  });
  if (!debit) return { ok: false as const, reason: "debit" as const };

  const newPaid = (loan.paid || 0) + pay;
  const cleared = newPaid >= loan.dueAmount;
  await client.loansCollection.updateOne(
    { loanId: loan.loanId },
    {
      $set: {
        paid: newPaid,
        status: cleared ? "repaid" : loan.status,
        ...(cleared ? { repaidAt: new Date() } : {}),
        updatedAt: new Date(),
      },
    },
  );
  let creditGain = 0;
  if (cleared && loan.status === "active") {
    creditGain = repayCredit(loan);
    if (creditGain > 0) {
      creditService.award(client, userId, guildId, "loan_repaid", { member, amount: creditGain }).catch(() => {});
    }
  }
  return {
    ok: true as const,
    pay,
    cleared,
    creditGain,
    remaining: Math.max(0, loan.dueAmount - newPaid),
    loan,
    walletAfter: debit.doc?.totalCoins ?? wallet - pay,
  };
}

// 排程用：處理所有逾期貸款，加罰、扣信用、標記違約。回傳處理統計。
async function processOverdue(client: Client) {
  const col = client.loansCollection;
  if (!col) return { penalized: 0, defaulted: 0 };
  const c = cfg();
  const now = new Date();
  const due = await col.find({ status: "active", dueAt: { $lt: now } }).toArray();
  let penalized = 0;
  let defaulted = 0;
  const penaltyRate = c.overdueDailyPenaltyRate ?? 0.03;
  const defaultAfter = c.defaultAfterDays ?? 14;

  for (const loan of due) {
    // 逼幣關閉時玩家沒辦法還款，暫停加罰；重新打開後從當天繼續算
    if (!isModuleEnabled(loan.guildId, "economy")) continue;
    const overdueDays = (loan.overdueDays || 0) + 1;
    const penalty = Math.floor(loan.principal * penaltyRate);
    const isDefault = overdueDays >= defaultAfter;
    await col.updateOne(
      { loanId: loan.loanId },
      {
        $inc: { dueAmount: penalty },
        $set: { overdueDays, status: isDefault ? "defaulted" : "active", updatedAt: now },
      },
    );
    await creditService.penalize(client, loan.userId, loan.guildId, "loan_overdue_daily", 1).catch(() => {});
    penalized += 1;
    if (isDefault) {
      await creditService.penalize(client, loan.userId, loan.guildId, "loan_default", 1).catch(() => {});
      defaulted += 1;
    }
  }
  return { penalized, defaulted };
}

export { cfg, listActive, hasDefault, repaymentBlock, take, repay, processOverdue };
