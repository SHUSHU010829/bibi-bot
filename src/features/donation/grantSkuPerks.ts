import "colors";
import { ContainerBuilder, TextDisplayBuilder, MessageFlags } from "discord.js";
import logger from "../../utils/logger";
import { trackError } from "../../utils/errorTracker";
import { donation } from "../../config";
import { platformLabel } from "./code";
import type { SendableChannels, Client } from "discord.js";
import type { DonationSku } from "./code";
import { town } from "../../config";
import { isTownLive } from "../town/access";
import { grantSupplies } from "../town/supplies";

// SKU 的 item → MiningProfiles 欄位對照。獨立小額商品發放走這裡，不碰依金額換算的方案回饋。
const SKU_ITEM_FIELD: Record<string, string> = {
  batch_pass: "batch_pass_count",
};

/**
 * 發放獨立商品（SKU）。目前僅有「連續通行證」。
 * 呼叫端已保證：tradeNo 冪等、實付金額 ≥ skuDef.minAmount、session 已翻 completed。
 * announce=false 可關掉頻道公告（管理員補償性發券時用），DM 收據一律照發。
 * 回傳 record updates（哪些欄位翻 true）。
 */
/** 發放 SKU 時用得到的付款紀錄欄位 */
interface SkuRecord {
  userId: string;
  guildId: string;
  tradeNo: string;
  amountNtd?: number;
  platform?: string;
}

interface SkuUpdates {
  itemsGranted?: boolean;
  dmSent?: boolean;
  announced?: boolean;
}

async function grantSkuPerks(
  client: Client,
  {
    record,
    skuDef,
    announce = true,
  }: {
    record: SkuRecord;
    skuDef: DonationSku;
    announce?: boolean;
  },
) {
  const updates: SkuUpdates = {};
  const { userId, guildId } = record;

  // 開放逼逼鎮後通行證用不到了，已經付款的改發行動力補給
  const asSupply = isTownLive() && skuDef.item === "batch_pass";
  const field = asSupply ? undefined : SKU_ITEM_FIELD[skuDef.item];
  if (asSupply && skuDef.qty > 0) {
    try {
      await grantSupplies(client, userId, guildId, skuDef.qty * town.retired.donationPassSupplies);
      updates.itemsGranted = true;
    } catch (err) {
      logger.error(
        { source: "donation-grant", phase: "sku-supplies", tradeNo: record.tradeNo, err: (err as Error).message },
        "sku supply grant failed",
      );
      trackError("donation-grant", err, { phase: "sku-supplies", tradeNo: record.tradeNo });
    }
  }
  if (field && skuDef.qty > 0 && client.miningProfilesCollection) {
    try {
      await client.miningProfilesCollection.updateOne(
        { userId, guildId },
        { $inc: { [field]: skuDef.qty }, $set: { updatedAt: new Date() } },
        { upsert: true },
      );
      updates.itemsGranted = true;
    } catch (err) {
      logger.error(
        {
          source: "donation-grant",
          phase: "sku-items",
          tradeNo: record.tradeNo,
          err: (err as Error).message,
        },
        "sku item grant failed",
      );
      trackError("donation-grant", err, {
        phase: "sku-items",
        tradeNo: record.tradeNo,
      });
    }
  }

  try {
    await sendSkuDm(client, record, skuDef);
    updates.dmSent = true;
  } catch (err) {
    logger.warn(
      {
        source: "donation-grant",
        phase: "sku-dm",
        tradeNo: record.tradeNo,
        err: (err as Error).message,
      },
      "sku DM failed (user may have DMs off)",
    );
  }

  if (announce && donation?.announceChannelId) {
    try {
      await announceSku(client, record, skuDef);
      updates.announced = true;
    } catch (err) {
      logger.warn(
        {
          source: "donation-grant",
          phase: "sku-announce",
          tradeNo: record.tradeNo,
          err: (err as Error).message,
        },
        "sku announce failed",
      );
    }
  }

  return updates;
};

async function announceSku(client: Client, record: SkuRecord, skuDef: DonationSku) {
  const channelId = donation.announceChannelId;
  const channel =
    client.channels.cache.get(channelId) ||
    (await client.channels.fetch(channelId).catch(() => null));
  if (!channel || !channel.isTextBased?.()) {
    throw new Error(`announce channel ${channelId} not text-based`);
  }
  // isTextBased() 窄化後仍含沒有 send 的 PartialGroupDMChannel
  const announceChannel = channel as SendableChannels;
  const content = `🎉 <@${record.userId}> 抖內 **NT$${record.amountNtd}** 購買 **🎟️ ${skuDef.name}**，讓逼逼機器人吃上一頓飯啦！十分感謝你！`;
  await announceChannel.send({
    content,
    allowedMentions: { users: [record.userId] },
  });
}

async function sendSkuDm(client: Client, record: SkuRecord, skuDef: DonationSku) {
  const user =
    client.users.cache.get(record.userId) ||
    (await client.users.fetch(record.userId).catch(() => null));
  if (!user) throw new Error(`user ${record.userId} not fetchable`);

  const THANKFUL_EMOJI = "<:thankful:1509781026761736282>";
  // MANUAL- 開頭是管理員手動核發時合成的內部編號，對玩家沒有意義，不要顯示。
  const showTradeNo = record.tradeNo && !record.tradeNo.startsWith("MANUAL-");
  const lines = [
    `# ${THANKFUL_EMOJI} 購買成功，謝謝你的支持！`,
    "",
    `金額：**NT$${record.amountNtd}**　·　平台：${platformLabel(record.platform)}`,
    ...(showTradeNo ? [`交易編號：\`${record.tradeNo}\``] : []),
    "",
    `## 🎟️ ${skuDef.name}`,
    ...(isTownLive()
      ? [`- 改版後通行證換成 🍱 行動力補給 ×${skuDef.qty * town.retired.donationPassSupplies}`, "", "到 `/鎮` 使用。"]
      : [
          `- 已放入你的背包 ×${skuDef.qty}`,
          "",
          "到 `/背包` 切到「🎟️ 通行證」分類按「啟用」，啟用後 1 小時內無視等級即可連續挖礦與連續釣魚。",
          "-# 連續操作仍照冷卻扣 CD 縮短券，記得先備好券！",
        ]),
  ];

  const container = new ContainerBuilder()
    .setAccentColor(0xd8e3c4)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join("\n")),
    );

  await user.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  });
}

module.exports.SKU_ITEM_FIELD = SKU_ITEM_FIELD;

export = Object.assign(grantSkuPerks, { SKU_ITEM_FIELD });
