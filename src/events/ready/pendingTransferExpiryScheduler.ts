import "colors";
import { MessageFlags } from "discord.js";
import { registerCron } from "../../utils/cronRegistry";
import * as pendingTransferService from "../../features/economy/pendingTransferService";
import { buildRefundContainer } from "../../features/economy/pendingTransferView";
import type { PendingTransfer } from "../../types/db";
import type { Client, GuildTextBasedChannel } from "discord.js";

// 每 5 分鐘掃過期的待收轉帳 / 贈送：逾時未答覆 → 退回寄件方、編輯原訊息移除按鈕、DM 通知雙方。

async function editOriginalMessage(client: Client, offer: PendingTransfer) {
  if (!offer.channel_id || !offer.message_id) return;
  try {
    // 託管轉帳的卡片一定發在文字頻道（要 fetch 回原訊息改成退款畫面）
    const channel = (client.channels.cache.get(offer.channel_id) ||
      (await client.channels
        .fetch(offer.channel_id)
        .catch(() => null))) as GuildTextBasedChannel | null;
    if (!channel) return;
    const message = await channel.messages.fetch(offer.message_id).catch(() => null);
    if (!message) return;
    await message.edit({
      components: [buildRefundContainer(offer, "expired")],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { users: [] },
    });
  } catch (_) {
    /* 訊息可能已被刪，靜默 */
  }
}

function dm(client: Client, userId: string, content: string) {
  client.users
    .fetch(userId)
    .then((u) => u.send({ content }))
    .catch(() => {});
}

async function sweepOnce(client: Client) {
  const expired = await pendingTransferService.sweepExpired(client);
  for (const offer of expired) {
    await editOriginalMessage(client, offer);
    const label = offer.kind === "coin" ? "轉帳" : "贈送";
    dm(client, offer.sender_id, `⌛ <@${offer.recipient_id}> 未在 24 小時內回覆你的${label}，已全額退回你的帳戶。`);
  }
  const reminded = await pendingTransferService.sweepReminders(client);
  return { expired: expired.length, reminded };
}

async function pendingTransferExpiryScheduler(client: Client) {
  registerCron(client, {
    name: "pendingTransfer.expiry",
    label: "待收轉帳／贈送逾時退回＋提醒",
    schedule: "*/5 * * * *",
    runner: () => sweepOnce(client),
  });
}

export = pendingTransferExpiryScheduler;
