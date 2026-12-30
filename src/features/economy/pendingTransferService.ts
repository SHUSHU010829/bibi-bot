import { MessageFlags } from "discord.js";
import type { Client, GuildMember, User } from "discord.js";
import { coinSystem, gift } from "../../config";
import * as transferService from "./transferService";
import * as giftService from "../mining/giftService";
import { buildOfferContainer, summaryOf } from "./pendingTransferView";
import { fields } from "../../types/mongo";
import type {
  PendingCoinTransfer,
  PendingItemTransfer,
  PendingTransfer,
  PendingTransferStatus,
} from "../../types/db";

import type { MemberLike } from "../../utils/memberRoles";
import logger = require("../../utils/logger");
// 待收轉帳 / 贈送：寄件方送出時先「託管」（扣款 / 扣物），收件方在 24 小時內
// 可選擇「收下」或「拒收」，逾時未答覆由 scheduler 自動退回。
//
// coin  → transferService.holdTransfer / deliverTransfer / refundTransfer
// item  → giftService.holdGift / deliverGift / refundGift

function coinCfg() {
  return coinSystem?.transfer || {};
}
function giftCfg() {
  return gift || {};
}

function genOfferId(senderId: string, recipientId: string): string {
  return `ptx-${Date.now()}-${String(senderId).slice(-5)}${String(recipientId).slice(-5)}`;
}

async function countPending(client: Client, guildId: string, senderId: string): Promise<number> {
  if (!client.pendingTransfersCollection) return 0;
  return client.pendingTransfersCollection.countDocuments({
    guild_id: guildId,
    sender_id: senderId,
    status: "pending",
  });
}

export async function getOffer(client: Client, offerId: string): Promise<PendingTransfer | null> {
  if (!client.pendingTransfersCollection) return null;
  return client.pendingTransfersCollection.findOne({ offer_id: offerId });
}

// 送出後把訊息位置寫回，讓 scheduler / handler 能編輯原訊息移除按鈕。
export async function setOfferMessage(
  client: Client,
  offerId: string,
  channelId: string,
  messageId: string,
  isDm = false,
): Promise<void> {
  if (!client.pendingTransfersCollection) return;
  await client.pendingTransfersCollection
    .updateOne(
      { offer_id: offerId },
      { $set: fields<PendingTransfer>({ channel_id: channelId, message_id: messageId, dm: !!isDm }) }
    )
    .catch(() => {});
}

async function guildNameOf(client: Client, guildId: string): Promise<string | null> {
  const g = client.guilds?.cache?.get(guildId) || (await client.guilds?.fetch(guildId).catch(() => null));
  return g?.name || null;
}

// DM 收款人待收邀請（含收下 / 拒收按鈕）。成功回 { via:"dm" } 並記錄 DM 訊息位置；
// 對方關閉私訊 / 抓不到使用者則回 { via:"dm_failed" }，交由呼叫端 fallback 到頻道。
export async function notifyRecipient(
  client: Client,
  offer: PendingTransfer,
): Promise<{ via: "dm" | "dm_failed" }> {
  try {
    const user = await client.users.fetch(offer.recipient_id);
    const guildName = await guildNameOf(client, offer.guild_id);
    const msg = await user.send({
      components: [buildOfferContainer(offer, { includeCancel: false, guildName })],
      flags: MessageFlags.IsComponentsV2,
    });
    await setOfferMessage(client, offer.offer_id, msg.channelId, msg.id, true);
    return { via: "dm" };
  } catch {
    return { via: "dm_failed" };
  }
}

// /待收 清單：我要收的（incoming）＋ 我送出的（outgoing），只列仍有效的 pending。
export async function listForUser(
  client: Client,
  guildId: string,
  userId: string,
): Promise<{ incoming: PendingTransfer[]; outgoing: PendingTransfer[] }> {
  if (!client.pendingTransfersCollection) return { incoming: [], outgoing: [] };
  const now = new Date();
  const [incoming, outgoing] = await Promise.all([
    client.pendingTransfersCollection
      .find({ guild_id: guildId, recipient_id: userId, status: "pending", expires_at: { $gt: now } })
      .sort({ created_at: 1 })
      .toArray(),
    client.pendingTransfersCollection
      .find({ guild_id: guildId, sender_id: userId, status: "pending", expires_at: { $gt: now } })
      .sort({ created_at: 1 })
      .toArray(),
  ]);
  return { incoming, outgoing };
}

// ── 建立邀請 ──────────────────────────────────────────────────────────────

export async function createCoinOffer(
  client: Client,
  {
    senderMember,
    targetMember,
    amount,
    note,
  }: { senderMember: GuildMember; targetMember: GuildMember; amount: number; note?: string | null },
): Promise<
  | { ok: false; reason: "no_db" }
  | { ok: false; reason: "too_many_pending"; max: number }
  | Extract<transferService.HoldResult, { ok: false }>
  | { ok: true; offer: PendingCoinTransfer; held: Extract<transferService.HoldResult, { ok: true }> }
> {
  if (!client.pendingTransfersCollection) return { ok: false, reason: "no_db" };

  const guildId = senderMember.guild.id;
  const senderId = senderMember.user.id;
  const maxPending = coinCfg().maxPendingPerUser ?? 10;
  if ((await countPending(client, guildId, senderId)) >= maxPending) {
    return { ok: false, reason: "too_many_pending", max: maxPending };
  }

  // 託管：立即扣寄件方本金 + 手續費
  const held = await transferService.holdTransfer(client, { senderMember, targetMember, amount, note });
  if (!held.ok) return held;

  const now = Date.now();
  const expiresMs = (coinCfg().offerExpiresHours ?? 24) * 3600 * 1000;
  const offer: PendingCoinTransfer = {
    offer_id: genOfferId(senderId, targetMember.user.id),
    guild_id: guildId,
    kind: "coin",
    sender_id: senderId,
    sender_name: held.senderName,
    recipient_id: targetMember.user.id,
    recipient_name: targetMember.displayName || targetMember.user.username,
    amount: held.amount,
    fee: held.fee,
    fee_rate: held.feeRate,
    note: held.note || null,
    transfer_id: held.transferId,
    status: "pending",
    channel_id: null,
    message_id: null,
    dm: false,
    last_reminded_at: null,
    created_at: new Date(now),
    expires_at: new Date(now + expiresMs),
    settled_at: null,
  };
  await client.pendingTransfersCollection.insertOne(offer);
  return { ok: true, offer, held };
}

export async function createItemOffer(
  client: Client,
  {
    giverMember,
    recipientUser,
    recipientMember,
    value,
    qty,
  }: {
    giverMember: GuildMember;
    recipientUser: User;
    recipientMember?: GuildMember | null;
    value: string;
    qty: number;
  },
): Promise<
  | { ok: false; reason: "disabled" }
  | { ok: false; reason: "too_many_pending"; max: number }
  | Extract<Awaited<ReturnType<typeof giftService.holdGift>>, { ok: false }>
  | {
      ok: true;
      offer: PendingItemTransfer;
      label: string;
      usedToday: number;
      dailyMax: number;
    }
> {
  if (!client.pendingTransfersCollection) return { ok: false, reason: "disabled" };

  const guildId = giverMember.guild.id;
  const giverId = giverMember.user.id;
  const maxPending = giftCfg().maxPendingPerUser ?? 10;
  if ((await countPending(client, guildId, giverId)) >= maxPending) {
    return { ok: false, reason: "too_many_pending", max: maxPending };
  }

  // 託管：立即扣送禮方物品 + 消耗當日次數
  const held = await giftService.holdGift(client, { giverId, guildId, value, qty });
  if (!held.ok) return held;

  const now = Date.now();
  const expiresMs = (giftCfg().offerExpiresHours ?? 24) * 3600 * 1000;
  const offer: PendingItemTransfer = {
    offer_id: genOfferId(giverId, recipientUser.id),
    guild_id: guildId,
    kind: "item",
    sender_id: giverId,
    sender_name: giverMember.displayName || giverMember.user.username,
    recipient_id: recipientUser.id,
    recipient_name: recipientMember?.displayName || recipientUser.username,
    item: { value, qty },
    status: "pending",
    channel_id: null,
    message_id: null,
    dm: false,
    last_reminded_at: null,
    created_at: new Date(now),
    expires_at: new Date(now + expiresMs),
    settled_at: null,
  };
  await client.pendingTransfersCollection.insertOne(offer);
  return { ok: true, offer, label: held.label, usedToday: held.usedToday, dailyMax: held.dailyMax };
}

// ── 樂觀鎖：pending → settling，搶到才處理 ─────────────────────────────────

async function lockOffer(client: Client, offerId: string): Promise<PendingTransfer | null> {
  // mongodb v6 的 findOneAndUpdate 直接回文件，原本的 `locked?.value || locked` 是 v5 殘留。
  return client.pendingTransfersCollection.findOneAndUpdate(
    { offer_id: offerId, status: "pending" },
    { $set: fields<PendingTransfer>({ status: "settling", updated_at: new Date() }) },
    { returnDocument: "after" }
  );
}

async function finalize(client: Client, offerId: string, status: PendingTransferStatus): Promise<void> {
  await client.pendingTransfersCollection.updateOne(
    { offer_id: offerId },
    { $set: fields<PendingTransfer>({ status, settled_at: new Date(), updated_at: new Date() }) }
  );
}

// 退回託管（拒收 / 逾時 / 交付失敗共用）。
async function refundEscrow(client: Client, offer: PendingTransfer, reason: string) {
  if (offer.kind === "coin") {
    return transferService.refundTransfer(client, {
      senderId: offer.sender_id,
      guildId: offer.guild_id,
      senderName: offer.sender_name,
      member: null,
      amount: offer.amount,
      fee: offer.fee,
      transferId: offer.transfer_id,
      reason,
    });
  }
  return giftService.refundGift(client, {
    giverId: offer.sender_id,
    guildId: offer.guild_id,
    value: giftService.offerValue(offer.item),
    qty: offer.item.qty,
  });
}

// ── 收下 / 拒收 / 取消 / 逾時 ──────────────────────────────────────────────

export async function acceptOffer(
  client: Client,
  {
    offerId,
    actorUser,
    actorMember,
  }: { offerId: string; actorUser: User; actorMember?: MemberLike },
) {
  if (!client.pendingTransfersCollection) return { ok: false as const, reason: "no_db" as const };
  const offer = await lockOffer(client, offerId);
  if (!offer) return { ok: false as const, reason: "gone" as const };

  // 鎖到但其實已過期 → 當退回處理，不交付
  if (new Date(offer.expires_at).getTime() < Date.now()) {
    await refundEscrow(client, offer, "expired").catch(() => {});
    await finalize(client, offerId, "expired");
    return { ok: false as const, reason: "expired" as const, offer };
  }

  if (offer.kind === "coin") {
    const delivered = await transferService.deliverTransfer(client, {
      targetUser: actorUser,
      targetMember: actorMember,
      guildId: offer.guild_id,
      senderId: offer.sender_id,
      amount: offer.amount,
      note: offer.note,
      transferId: offer.transfer_id,
    });
    if (!delivered.ok) {
      await refundEscrow(client, offer, "deliver_failed").catch(() => {});
      await finalize(client, offerId, "failed");
      return { ok: false as const, reason: "deliver_failed" as const, offer };
    }
    await finalize(client, offerId, "accepted");
    return { ok: true as const, kind: "coin" as const, offer, recipientAfter: delivered.recipientAfter };
  }

  // item
  const delivered = await giftService.deliverGift(client, {
    recipientId: offer.recipient_id,
    recipientName: offer.recipient_name,
    guildId: offer.guild_id,
    value: giftService.offerValue(offer.item),
    qty: offer.item.qty,
  });
  if (!delivered.ok) {
    await refundEscrow(client, offer, "deliver_failed").catch(() => {});
    await finalize(client, offerId, "failed");
    return { ok: false as const, reason: "deliver_failed" as const, offer };
  }
  await finalize(client, offerId, "accepted");
  return {
    ok: true as const,
    kind: "item" as const,
    offer,
    label: delivered.label,
    deliveredQty: delivered.deliveredQty,
    overflowQty: delivered.overflowQty,
    overflowCoins: delivered.overflowCoins,
  };
}

export async function rejectOffer(client: Client, { offerId }: { offerId: string }) {
  if (!client.pendingTransfersCollection) return { ok: false as const, reason: "no_db" as const };
  const offer = await lockOffer(client, offerId);
  if (!offer) return { ok: false as const, reason: "gone" as const };
  await refundEscrow(client, offer, "rejected").catch(() => {});
  await finalize(client, offerId, "rejected");
  return { ok: true as const, offer };
}

export async function cancelOffer(client: Client, { offerId }: { offerId: string }) {
  if (!client.pendingTransfersCollection) return { ok: false as const, reason: "no_db" as const };
  const offer = await lockOffer(client, offerId);
  if (!offer) return { ok: false as const, reason: "gone" as const };
  await refundEscrow(client, offer, "cancelled").catch(() => {});
  await finalize(client, offerId, "cancelled");
  return { ok: true as const, offer };
}

// scheduler：撈出所有過期 pending，逐一退回。回傳已退回的 offer 清單供通知 / 編輯訊息。
export async function sweepExpired(client: Client): Promise<PendingTransfer[]> {
  if (!client.pendingTransfersCollection) return [];
  const expired = await client.pendingTransfersCollection
    .find({ status: "pending", expires_at: { $lte: new Date() } })
    .toArray();

  const done: PendingTransfer[] = [];
  for (const raw of expired) {
    const offer = await lockOffer(client, raw.offer_id);
    if (!offer) continue;
    await refundEscrow(client, offer, "expired").catch((e) =>
      logger.error(`pending transfer refund ${offer.offer_id}: ${e}`)
    );
    await finalize(client, offer.offer_id, "expired");
    done.push(offer);
  }
  return done;
}

function reminderIntervalMs(kind: PendingTransfer["kind"]): number {
  const hours = kind === "coin" ? coinCfg().reminderIntervalHours : giftCfg().reminderIntervalHours;
  return (hours ?? 6) * 3600 * 1000;
}

// scheduler：對仍未回覆、距上次提醒已超過間隔的 pending offer 再 DM 提醒一次收款人。
// 回傳實際發出的提醒數。
export async function sweepReminders(client: Client): Promise<number> {
  if (!client.pendingTransfersCollection) return 0;
  const now = Date.now();
  const pending = await client.pendingTransfersCollection
    .find({ status: "pending", expires_at: { $gt: new Date(now) } })
    .toArray();

  let sent = 0;
  for (const offer of pending) {
    const baseline = new Date(offer.last_reminded_at || offer.created_at).getTime();
    if (now - baseline < reminderIntervalMs(offer.kind)) continue;

    try {
      const user = await client.users.fetch(offer.recipient_id);
      const label = offer.kind === "coin" ? "轉帳" : "贈送";
      const expiresEpoch = Math.floor(new Date(offer.expires_at).getTime() / 1000);
      await user.send({
        content:
          `⏳ 提醒：你有一筆待收${label}來自 <@${offer.sender_id}> — **${summaryOf(offer)}**，還沒回覆。\n` +
          `<t:${expiresEpoch}:R> 到期後會自動退回對方。到私訊或用 \`/信箱 待收\` 收下 / 拒收。`,
      });
      sent += 1;
    } catch {
      // 對方關私訊就跳過，不影響到期退回
    }
    await client.pendingTransfersCollection
      .updateOne(
        { offer_id: offer.offer_id, status: "pending" },
        { $set: fields<PendingTransfer>({ last_reminded_at: new Date(now) }) },
      )
      .catch(() => {});
  }
  return sent;
}

