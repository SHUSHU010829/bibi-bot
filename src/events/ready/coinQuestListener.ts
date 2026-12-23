// 金流副作用：賭桌 / 股市任務與遊戲區稱號解鎖檢查。
// 以 eventBus 訂閱方式接 coin.delta，不在 grantCoins 內寫死 hook——順便解掉
// grantCoins → questService 的循環依賴（見 docs/TYPESCRIPT_MIGRATION_PLAN.md §2.6）。
import type { Client } from "discord.js";
import * as bus from "../../features/eventBus";
import type { BusEvents } from "../../features/eventBus";
import * as questService from "../../features/quests/questService";
import notifyQuestClaim = require("../../features/quests/notifyQuestClaim");
import * as gameTitleService from "../../features/gameTitles/gameTitleService";

// source → 這筆金流代表完成了哪個新手任務
// （股票買單在前，賣單只能在曾買過之後，所以兩者都算完成 daily_stock）
const QUEST_BY_SOURCE = {
  bet: "daily_gamble",
  stock_buy: "daily_stock",
  stock_sell: "daily_stock",
};

// source → 遊戲區稱號分類（金流是各遊戲的共同出入口）
const TITLE_CATEGORIES_BY_SOURCE = {
  bet: ["casino", "lottery"],
  payout: ["casino", "lottery"],
  stock_buy: ["stock"],
  stock_sell: ["stock"],
  stock_dividend: ["stock"],
  mining_sell: ["mining"],
  auction_payout: ["auction"],
  market_payout: ["auction"],
  bulk_payout: ["auction"],
  bulk_sell_payout: ["auction"],
};

async function onCoinDelta(
  client: Client,
  { userId, guildId, source, member, username }: BusEvents["coin.delta"],
) {
  const questId = QUEST_BY_SOURCE[source as keyof typeof QUEST_BY_SOURCE];
  if (questId) {
    const res = await questService
      .markCompleted(client, userId, guildId, questId, { member, username })
      .catch(() => null);
    if (res?.autoClaimed) {
      await notifyQuestClaim(
        client,
        { user: member?.user, userId, guildId },
        res.autoClaimed
      );
    }
  }

  const categories =
    TITLE_CATEGORIES_BY_SOURCE[source as keyof typeof TITLE_CATEGORIES_BY_SOURCE];
  if (categories) {
    await gameTitleService
      .check(client, { userId, guildId, member }, categories)
      .catch(() => {});
  }
}

function coinQuestListener(client: Client) {
  bus.on("coin.delta", (p) => onCoinDelta(client, p));
}

export = coinQuestListener;
