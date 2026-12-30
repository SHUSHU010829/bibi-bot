// 公會商店：成員付七折，金庫補差額；一樣商品每週第一次賣出時金庫另付進貨費。兩邊的錢都直接銷毀。
import type { Client } from "discord.js";
import type { UpdateFilter, WithId } from "mongodb";
import { guildShop } from "../../../config";
import type { GuildClub, GuildClubMember, GuildShopPurchaseDoc } from "../../../types/db";
import type { MemberLike } from "../../../utils/memberRoles";
import { errStack } from "../../../utils/errorInfo";
import logger = require("../../../utils/logger");
import buyItem = require("../../shop/buyItem");
import * as guildClubService from "../guildClubService";
import { shelfOf, shopWeek, type ShelfOffer } from "./shelf";

const n = (v: number) => v.toLocaleString();

export interface Problem {
  title: string;
  detail: string;
  hint: string;
}
type Fail = { ok: false; problem: Problem };
const fail = (title: string, detail: string, hint: string): Fail => ({ ok: false, problem: { title, detail, hint } });

export interface ShopState {
  club: WithId<GuildClub>;
  /** 還沒滿入會時數時，滿的時間（毫秒） */
  eligibleAt: number | null;
  rows: { offer: ShelfOffer; bought: number; stocked: boolean; treasuryCost: number }[];
}

const isStocked = (club: GuildClub, week: string, offerId: string) =>
  club.shop_stock?.week === week && club.shop_stock.opened.includes(offerId);

function eligibleAt(membership: GuildClubMember): number | null {
  const at = new Date(membership.joined_at).getTime() + guildClubService.hoursToMs(guildShop.tenureHours);
  return at > Date.now() ? at : null;
}

export async function getState(
  client: Client,
  userId: string,
  guildId: string,
): Promise<{ ok: true; state: ShopState } | Fail> {
  const membership = await guildClubService.getMembership(client, userId, guildId);
  const found = membership && (await guildClubService.getClubById(client, membership.guild_club_id));
  if (!found) return fail("你還沒加入公會", "公會商店只賣給公會成員。", "用 /公會 申請 加入，或 /公會 建立 自己開一間。");
  const club = await guildClubService.settleLockedTreasury(client, found);
  const week = shopWeek();
  const purchases = await client.guildShopPurchasesCollection.findOne({ userId, guildId, week });
  return {
    ok: true,
    state: {
      club,
      eligibleAt: eligibleAt(membership),
      rows: shelfOf(club).map((offer) => {
        const stocked = isStocked(club, week, offer.id);
        return {
          offer,
          stocked,
          bought: purchases?.bought?.[offer.id] || 0,
          treasuryCost: offer.subsidy + (stocked ? 0 : guildShop.restockFee),
        };
      }),
    },
  };
}

/** 先佔一個本週名額；滿了回傳 false */
async function takeQuota(client: Client, key: { userId: string; guildId: string; week: string }, offer: ShelfOffer) {
  await client.guildShopPurchasesCollection
    .updateOne(key, { $setOnInsert: { ...key, bought: {}, created_at: new Date() } }, { upsert: true })
    .catch((e) => {
      if (e?.code !== 11000) throw e;
    });
  const field = `bought.${offer.id}` as `bought.${string}`;
  const res = await client.guildShopPurchasesCollection.updateOne(
    { ...key, [field]: { $not: { $gte: offer.weeklyLimit } } },
    { $inc: { [field]: 1 } } as UpdateFilter<GuildShopPurchaseDoc>,
  );
  return res.modifiedCount > 0;
}

const returnQuota = (client: Client, key: { userId: string; guildId: string; week: string }, offer: ShelfOffer) =>
  client.guildShopPurchasesCollection.updateOne(key, {
    $inc: { [`bought.${offer.id}`]: -1 },
  } as UpdateFilter<GuildShopPurchaseDoc>);

/** 從金庫扣補貼（與進貨費），餘額不夠就整筆不扣。進貨記號和扣款寫在同一次更新，同時下單也只付一次進貨費。 */
async function chargeTreasury(
  client: Client,
  clubId: string,
  week: string,
  offer: ShelfOffer,
): Promise<{ restocked: boolean; cost: number } | null> {
  const base = { guild_club_id: clubId, disbanded_at: null };
  const stocked = { "shop_stock.week": week, "shop_stock.opened": offer.id };
  const payStocked = () =>
    client.guildsClubCollection.updateOne(
      { ...base, ...stocked, treasury_current: { $gte: offer.subsidy } },
      { $inc: { treasury_current: -offer.subsidy }, $set: { updated_at: new Date() } },
    );

  if ((await payStocked()).modifiedCount) return { restocked: false, cost: offer.subsidy };
  const cost = offer.subsidy + guildShop.restockFee;
  const opened = await client.guildsClubCollection.updateOne(
    { ...base, $nor: [stocked], treasury_current: { $gte: cost } },
    [
      {
        $set: {
          treasury_current: { $subtract: ["$treasury_current", cost] },
          updated_at: "$$NOW",
          shop_stock: {
            week,
            opened: {
              $cond: [
                { $eq: ["$shop_stock.week", week] },
                { $concatArrays: ["$shop_stock.opened", [offer.id]] },
                [offer.id],
              ],
            },
          },
        },
      },
    ],
  );
  if (opened.modifiedCount) return { restocked: true, cost };
  // 兩步之間剛好有人先進了貨
  return (await payStocked()).modifiedCount ? { restocked: false, cost: offer.subsidy } : null;
}

const refundTreasury = (client: Client, clubId: string, week: string, offer: ShelfOffer, paid: { restocked: boolean; cost: number }) =>
  Promise.all([
    client.guildsClubCollection.updateOne({ guild_club_id: clubId }, { $inc: { treasury_current: paid.cost } }),
    paid.restocked
      ? client.guildsClubCollection.updateOne(
          { guild_club_id: clubId, "shop_stock.week": week },
          { $pull: { "shop_stock.opened": offer.id } },
        )
      : null,
  ]);

export interface BuyResult {
  ok: true;
  offer: ShelfOffer;
  treasuryCost: number;
  restocked: boolean;
  balanceAfter: number;
  expiresAt: Date | null;
}

export async function buy(
  client: Client,
  actor: { userId: string; guildId: string; username?: string; member?: MemberLike },
  offerId: string,
): Promise<BuyResult | Fail> {
  const loaded = await getState(client, actor.userId, actor.guildId);
  if (!loaded.ok) return loaded;
  const { club, rows, eligibleAt: waitUntil } = loaded.state;
  if (waitUntil) {
    return fail(
      "入會時間還不夠",
      `入會滿 ${guildShop.tenureHours} 小時才能買，你在 <t:${Math.floor(waitUntil / 1000)}:R> 滿。`,
      "時間到了再回來，貨架每週一換。",
    );
  }
  const row = rows.find((r) => r.offer.id === offerId);
  if (!row) return fail("這樣商品已經下架", "貨架每週一會換新。", "重新打開公會商店看這週賣什麼。");
  const { offer } = row;

  const wallet = await client.userCoinsCollection.findOne({ userId: actor.userId, guildId: actor.guildId });
  const balance = wallet?.totalCoins || 0;
  if (balance < offer.price) {
    return fail("逼幣不夠", `需要 ${n(offer.price)}，你有 ${n(balance)}，還差 ${n(offer.price - balance)}。`, "出勤或打工再回來買。");
  }

  const week = shopWeek();
  const quotaKey = { userId: actor.userId, guildId: actor.guildId, week };
  if (!(await takeQuota(client, quotaKey, offer))) {
    return fail("這週買完了", `「${offer.item.name}」每人每週 ${offer.weeklyLimit} 份，你已經買了 ${offer.weeklyLimit} 份。`, "下週一重新計算。");
  }

  const paid = await chargeTreasury(client, club.guild_club_id, week, offer);
  if (!paid) {
    await returnQuota(client, quotaKey, offer);
    return fail(
      "金庫不足",
      `這筆需要金庫出 ${n(row.treasuryCost)}，目前可分配餘額 ${n(club.treasury_current || 0)}。你的錢沒有被扣。`,
      "用 /公會 捐款 補金庫，或挑已經進貨的商品。",
    );
  }

  const undo = async () => {
    await refundTreasury(client, club.guild_club_id, week, offer, paid);
    await returnQuota(client, quotaKey, offer);
  };
  const writeLog = (source: "guild_shop" | "guild_shop_interrupted") =>
    client.guildClubLogsCollection
      .insertOne({
        guild_club_id: club.guild_club_id,
        user_id: actor.userId,
        amount: -paid.cost,
        source,
        meta: { offer: offer.id, restocked: paid.restocked, price: offer.price },
        createdAt: new Date(),
      })
      .catch((e) => logger.warn(`[GUILD_SHOP] 金庫流水寫入失敗：${e.message}`));
  let bought: Awaited<ReturnType<typeof buyItem>>;
  try {
    bought = await buyItem(client, { ...actor, itemId: offer.item.id, offer: { item: offer.item, source: "guild_shop_buy" } });
  } catch (e) {
    // 不知道停在扣款前還是後，金庫不退，避免玩家拿到貨又退補貼；流水查得到
    logger.error(`[GUILD_SHOP] ${actor.userId} 買 ${offer.id} 中斷，金庫已付 ${paid.cost}：${errStack(e)}`);
    await writeLog("guild_shop_interrupted");
    throw e;
  }
  if (!bought.ok) {
    await undo();
    return fail("沒有買成", bought.error, "你的錢和公會金庫都沒有被扣。");
  }

  await writeLog("guild_shop");
  return {
    ok: true,
    offer,
    treasuryCost: paid.cost,
    restocked: paid.restocked,
    balanceAfter: bought.balanceAfter,
    expiresAt: bought.expiresAt,
  };
}
