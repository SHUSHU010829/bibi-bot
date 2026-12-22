import "colors";
import crypto from "crypto";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { mining } from "../../config";
import { getOrCreate, backpackCapacity, backpackUsed } from "../mining/miningProfile";
import type { MailboxReason, MarketItemType, MarketplaceMail } from "../../types/db";

// 退款信箱：當市集 / 交易所退還礦石、但玩家背包已滿時，把溢出的礦石暫存到這裡，
// 由玩家用 /信箱 自行領取。fish / coin / 作物等沒有容量上限的物品不會走這裡。

function genMailId(): string {
  return crypto.randomBytes(6).toString("hex").toUpperCase();
}

// 把整筆物品丟進信箱（呼叫端已決定要走信箱）
export async function deposit(
  client: Client,
  {
    userId,
    guildId,
    source,
    itemType,
    itemKey,
    qty,
    listingId = null,
    listingType = null,
    reason = "overflow",
  }: {
    userId: string;
    guildId: string;
    source?: string;
    itemType: MarketItemType;
    itemKey: string;
    qty: number;
    listingId?: string | number | null;
    listingType?: string | null;
    reason?: MailboxReason | string;
  },
): Promise<MarketplaceMail | null> {
  if (!client.marketplaceMailboxCollection) return null;
  if (!qty || qty <= 0) return null;
  const mail: MarketplaceMail = {
    mail_id: genMailId(),
    user_id: userId,
    guild_id: guildId,
    source,
    item_type: itemType,
    item_key: itemKey,
    qty,
    listing_id: listingId,
    listing_type: listingType,
    reason,
    created_at: new Date(),
  };
  await client.marketplaceMailboxCollection.insertOne(mail);
  return mail;
}

// 嘗試退還礦石，背包放不下的部分寫進信箱。
// 回傳 { delivered, mailed, mail }。delivered + mailed === qty。
export async function refundOreWithOverflow(
  client: Client,
  {
    userId,
    guildId,
    ore,
    qty,
    source,
    listingId,
    listingType,
    reason = "expired",
  }: {
    userId: string;
    guildId: string;
    ore: string;
    qty: number;
    source?: string;
    listingId?: string | number | null;
    listingType?: string | null;
    reason?: MailboxReason | string;
  },
): Promise<{
  delivered: number;
  mailed: number;
  mail: MarketplaceMail | null;
  cap?: number;
  used?: number;
}> {
  if (!qty || qty <= 0) return { delivered: 0, mailed: 0, mail: null };

  const profile = await getOrCreate(client, userId, guildId);
  const cap = backpackCapacity(profile, mining);
  const used = backpackUsed(profile);
  const free = Math.max(0, cap - used);
  const delivered = Math.min(free, qty);
  const mailedQty = qty - delivered;

  if (delivered > 0) {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId },
      { $inc: { [`backpack.${ore}`]: delivered }, $set: { updatedAt: new Date() } },
    );
  }

  let mail: MarketplaceMail | null = null;
  if (mailedQty > 0) {
    mail = await deposit(client, {
      userId,
      guildId,
      source,
      itemType: "ore",
      itemKey: ore,
      qty: mailedQty,
      listingId,
      listingType,
      reason,
    });
  }

  return { delivered, mailed: mailedQty, mail, cap, used };
}

export async function listMail(
  client: Client,
  userId: string,
  guildId: string,
): Promise<WithId<MarketplaceMail>[]> {
  if (!client.marketplaceMailboxCollection) return [];
  return client.marketplaceMailboxCollection
    .find({ user_id: userId, guild_id: guildId })
    .sort({ created_at: 1 })
    .toArray();
}

export async function getMail(
  client: Client,
  mailId: string,
  guildId: string,
): Promise<WithId<MarketplaceMail> | null> {
  if (!client.marketplaceMailboxCollection) return null;
  return client.marketplaceMailboxCollection.findOne({ mail_id: mailId, guild_id: guildId });
}

type ClaimResult =
  | { ok: false; reason: "disabled" | "not_found" | "not_owner" }
  | { ok: false; reason: "backpack_full"; cap: number; used: number; mail: WithId<MarketplaceMail> }
  | {
      ok: true;
      claimed: number;
      remaining: number;
      mail: WithId<MarketplaceMail>;
      cap?: number;
      used?: number;
    };

// 嘗試領取一筆信箱物品。背包放不下時退一個明確的 reason。
// 部分領取：可以放多少就放多少，剩下的更新 qty 留在信箱。
export async function claimMail(
  client: Client,
  { mailId, userId, guildId }: { mailId: string; userId: string; guildId: string },
): Promise<ClaimResult> {
  if (!client.marketplaceMailboxCollection) return { ok: false, reason: "disabled" };

  const mail = await client.marketplaceMailboxCollection.findOne({
    mail_id: mailId,
    guild_id: guildId,
  });
  if (!mail) return { ok: false, reason: "not_found" };
  if (mail.user_id !== userId) return { ok: false, reason: "not_owner" };

  if (mail.item_type !== "ore") {
    await client.marketplaceMailboxCollection.deleteOne({ mail_id: mailId });
    await client.miningProfilesCollection
      .updateOne(
        { userId, guildId },
        {
          $inc: {
            [`${mail.item_type === "fish" ? "fish_bag" : "veggie_bag"}.${mail.item_key}`]: mail.qty,
          },
          $set: { updatedAt: new Date() },
        },
      )
      .catch(() => {});
    return { ok: true, claimed: mail.qty, remaining: 0, mail };
  }

  const profile = await getOrCreate(client, userId, guildId);
  const cap = backpackCapacity(profile, mining);
  const used = backpackUsed(profile);
  const free = Math.max(0, cap - used);
  if (free <= 0) return { ok: false, reason: "backpack_full", cap, used, mail };

  const claimed = Math.min(free, mail.qty);
  const remaining = mail.qty - claimed;

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: { [`backpack.${mail.item_key}`]: claimed }, $set: { updatedAt: new Date() } },
  );

  if (remaining > 0) {
    await client.marketplaceMailboxCollection.updateOne(
      { mail_id: mailId },
      { $set: { qty: remaining, updated_at: new Date() } },
    );
  } else {
    await client.marketplaceMailboxCollection.deleteOne({ mail_id: mailId });
  }

  return { ok: true, claimed, remaining, mail, cap, used };
}

export async function countMail(client: Client, userId: string, guildId: string): Promise<number> {
  if (!client.marketplaceMailboxCollection) return 0;
  return client.marketplaceMailboxCollection.countDocuments({
    user_id: userId,
    guild_id: guildId,
  });
}
