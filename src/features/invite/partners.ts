// 同鄉獎勵：開鎮後邀請人和朋友是同鄉，朋友達標後發稱號和限定顏色，一起打完遠征再各拿補給。
import type { Client, Guild, GuildMember } from "discord.js";
import type { WithId } from "mongodb";
import { inviteSystem, town } from "../../config";
import type { ExpeditionDoc, InviteRecordDoc, UserInventoryDoc } from "../../types/db";
import { withUserLock } from "../../utils/userLock";
import * as gameTitleService from "../gameTitles/gameTitleService";
import type { ShopItemType } from "../shop/catalog";
import equipItem = require("../shop/equipItem");
import { grantSupplies } from "../town/supplies";
import logger = require("../../utils/logger");
import { monthStart } from "./stayReward";

const DAY_MS = 86400000;
const cfg = inviteSystem.stay;
const { color } = cfg;
const COLOR_TYPES: ShopItemType[] = ["role_color", "role_color_custom"];

export interface PartnerPayout {
  inviterId: string;
  inviteeId: string;
  /** 邀請人這個月的份領滿了，只有朋友拿 */
  inviterPaid: boolean;
}

const trackingSince = (now = Date.now()) => new Date(now - cfg.trackDays * DAY_MS);

/** 限定顏色加 30 天；已經有的往後延。同一位朋友只算一次。 */
async function grantColor(client: Client, guild: Guild, member: GuildMember | null, record: InviteRecordDoc): Promise<void> {
  const { inviterId: userId, guildId, inviteeId } = record;
  const mine = { userId, guildId, itemId: color.itemId };
  if (await client.userInventoryCollection.findOne({ ...mine, grants: inviteeId })) return;
  const now = new Date();
  const term = color.days * DAY_MS;
  const extended = await client.userInventoryCollection.updateOne(
    { ...mine, expired: { $ne: true }, expiresAt: { $gt: now } },
    [
      {
        $set: {
          expiresAt: { $add: ["$expiresAt", term] },
          grants: { $concatArrays: [{ $ifNull: ["$grants", []] }, [inviteeId]] },
          updatedAt: now,
        },
      },
    ],
  );
  if (extended.modifiedCount) return;

  const { insertedId } = await client.userInventoryCollection.insertOne({
    ...mine,
    name: color.name,
    type: "role_color",
    payload: { hex: color.hex, roleName: color.roleName },
    equipped: false,
    expiresAt: new Date(now.getTime() + term),
    acquiredAt: now,
    updatedAt: now,
    source: "invite",
    freeGrant: true,
    grants: [inviteeId],
  } as UserInventoryDoc);
  // 已經用別的顏色就不換掉，放在背包等玩家自己選
  const wearing = await client.userInventoryCollection.findOne({
    userId,
    guildId,
    type: { $in: COLOR_TYPES },
    equipped: true,
    // 到期但還沒被排程清掉的不算
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
  });
  if (!member || wearing) return;
  const result = await equipItem(client, { userId, guildId, guild, member, inventoryId: String(insertedId) });
  if (!result.ok) logger.warn(`[INVITE] ${userId} 的限定顏色沒套用，留在背包：${result.error}`);
}

/** 第一筆獎勵發出後補上稱號和顏色。每一步重跑都不會重複，最後才記完成。 */
export async function grantPerks(client: Client, guild: Guild, record: WithId<InviteRecordDoc>): Promise<void> {
  const { guildId, inviterId, inviteeId } = record;
  const inviter = await guild.members.fetch(inviterId).catch(() => null);
  await gameTitleService.grant(client, { userId: inviterId, guildId, titleId: cfg.inviterTitle, source: "invite" });
  await gameTitleService.grant(client, { userId: inviteeId, guildId, titleId: cfg.inviteeTitle, source: "invite" });
  await grantColor(client, guild, inviter, record);
  await client.inviteRecordsCollection.updateOne({ _id: record._id }, { $set: { perksPaidAt: new Date() } });
}

/** 邀請人這個月還能不能領同鄉補給 */
const inviterHasRoom = async (client: Client, guildId: string, inviterId: string): Promise<boolean> =>
  (await client.inviteRecordsCollection.countDocuments({
    guildId,
    inviterId,
    partnerPaidAt: { $gte: monthStart() },
    partnerInviterPaid: true,
  })) < cfg.partnerMonthlyMax;

/** 三棒都打完的遠征結算後，隊裡第一次一起打的同鄉各拿補給 */
export async function rewardPartners(client: Client, doc: ExpeditionDoc, fullLegs: number): Promise<PartnerPayout[]> {
  if (doc.legs.length < fullLegs) return [];
  const { guildId } = doc;
  const members = [...new Set(doc.legs.map((leg) => leg.userId))];
  const pairs = await client.inviteRecordsCollection
    .find({
      guildId,
      plan: 2,
      status: "active",
      inviterId: { $in: members },
      inviteeId: { $in: members },
      // 達標之後才開的團才算
      firstPaidAt: { $lte: doc.created_at },
      joinedAt: { $gte: trackingSince(doc.created_at.getTime()) },
      partnerPaidAt: { $exists: false },
    })
    .toArray();
  const paid: PartnerPayout[] = [];
  for (const { _id, inviterId, inviteeId } of pairs) {
    const inviterPaid = await withUserLock(`invite_partner:${inviterId}`, async () => {
      const room = await inviterHasRoom(client, guildId, inviterId);
      const claimed = await client.inviteRecordsCollection.updateOne(
        { _id, partnerPaidAt: { $exists: false } },
        { $set: { partnerPaidAt: new Date(), partnerInviterPaid: room } },
      );
      return claimed.modifiedCount ? room : null;
    });
    if (inviterPaid === null) continue;
    await grantSupplies(client, inviteeId, guildId, cfg.partnerSupplies);
    if (inviterPaid) await grantSupplies(client, inviterId, guildId, cfg.partnerSupplies);
    paid.push({ inviterId, inviteeId, inviterPaid });
  }
  return paid;
}

/** /鎮 上的同鄉那幾行；朋友加入 60 天內顯示 */
export async function partnerLines(client: Client, userId: string, guildId: string): Promise<string | undefined> {
  const all = await client.inviteRecordsCollection
    .find({
      guildId,
      plan: 2,
      status: "active",
      joinedAt: { $gte: trackingSince() },
      $or: [{ inviterId: userId }, { inviteeId: userId }],
    })
    .sort({ joinedAt: -1 })
    .toArray();
  if (!all.length) return undefined;
  // 已經可以一起領補給的排前面
  const ready = (r: InviteRecordDoc) => !!r.firstPaidAt && !r.partnerPaidAt;
  const records = [...all.filter(ready), ...all.filter((r) => !ready(r))].slice(0, cfg.partnersShown);
  const names = records.map((r) => `<@${r.inviterId === userId ? r.inviteeId : r.inviterId}>`).join("、");
  const lines = [`🏡 **同鄉**：${names}`];
  const gift = `行動力補給 ×${cfg.partnerSupplies}`;
  const waiting = records.filter((r) => !r.partnerPaidAt);
  const readyOne = records.find(ready);
  if (readyOne) {
    const full = readyOne.inviterId === userId && !(await inviterHasRoom(client, guildId, userId));
    lines.push(
      full
        ? `-# 你這個月的 ${cfg.partnerMonthlyMax} 次補給領滿了。現在一起打完接力遠征只有朋友拿${gift}，下個月再打就兩人都有，但朋友加入 ${cfg.trackDays} 天內才算。`
        : `-# 一起打完一次三棒的接力遠征，第一次各拿${gift}。`,
    );
  } else if (waiting.length) {
    const who = waiting.some((r) => r.inviteeId === userId) ? "你" : "朋友";
    lines.push(
      `-# ${who}待滿 ${cfg.firstDays} 天、${cfg.firstActiveDays} 天有活動後，一起打完一次接力遠征，各拿${gift}。新手第 ${town.unlock.expeditionDay} 天開放遠征，之前可以先各自出勤。`,
    );
  }
  return lines.join("\n");
}
