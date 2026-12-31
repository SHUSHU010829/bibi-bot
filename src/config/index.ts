// 統一 config 入口：把拆檔後的 JSON 區塊攤成具名 export。
// 各區塊請改 src/config/<區塊>.json，merge conflict 才會局部化。
//
// 這裡刻意逐一列出每個區塊的頂層 key，而不是 `export = { ...a, ...b }`：
// `export =` 的模組不能用 `import { shop } from "../config"` 取用（TS2305），
// 而那種寫法全專案有 270 處。新增 JSON 區塊時要把它的頂層 key 加進下面對應的一行，
// src/config/config.test.ts 會確認沒有漏掉。
import serverConfig from "./server";
import votingJson from "./voting.json";
import suggestionJson from "./suggestion.json";
import levelJson from "./level.json";
import freeGamesJson from "./freeGames.json";
import twitchJson from "./twitch.json";
import casinoJson from "./casino.json";
import shopJson from "./shop.json";
import welfareJson from "./welfare.json";
import questsJson from "./quests.json";
import stocksJson from "./stocks.json";
import stockEventsJson from "./stockEvents.json";
import recommendationJson from "./recommendation.json";
import presenceJson from "./presence.json";
import inviteJson from "./invite.json";
import welcomeJson from "./welcome.json";
import miningJson from "./mining.json";
import workJson from "./work.json";
import craftJson from "./craft.json";
import dungeonJson from "./dungeon.json";
import giftJson from "./gift.json";
import twitchPerksJson from "./twitch_perks.json";
import boosterPerksJson from "./booster_perks.json";
import titlesJson from "./titles.json";
import donationJson from "./donation.json";
import eventsJson from "./events.json";
import eventFundraiseJson from "./eventFundraise.json";
import encountersJson from "./encounters.json";
import marketplaceJson from "./marketplace.json";
import fishingJson from "./fishing.json";
import farmingJson from "./farming.json";
import barterJson from "./barter.json";
import treasureMapJson from "./treasureMap.json";
import coinHistoryJson from "./coinHistory.json";
import bossJson from "./boss.json";
import guildClubJson from "./guild_club.json";
import guildWarehouseJson from "./guild_warehouse.json";
import guildForgeJson from "./guild_forge.json";
import guildBuildingsJson from "./guild_buildings.json";
import guildBanquetJson from "./guild_banquet.json";
import worldEventsJson from "./world_events.json";
import { survey } from "./survey";
import gameRoomJson from "./gameRoom.json";
import rssWeeklyScheduleJson from "./rssWeeklySchedule.json";
import theftJson from "./theft.json";
import bankJson from "./bank.json";
import countdownJson from "./countdown.json";
import reminderJson from "./reminder.json";
import dbMaintenanceJson from "./dbMaintenance.json";
import maintenanceJson from "./maintenance.json";
import shareJson from "./share.json";
import supportJson from "./support.json";
import kobo99Json from "./kobo99.json";
import townJson from "./town.json";
import comebackJson from "./comeback.json";
import townGateJson from "./townGate.json";
import guildSettingsJson from "./guildSettings.json";
import scheduledPostsJson from "./scheduledPosts.json";

export const {
  normalChannelId,
  createVoiceChannelId,
  memberCountChannelId,
  roleMessageChannelId,
  commandChannels,
  commandChannelsHidden,
  memberCountFormat,
  memberCountFormatOther,
  morningMessage,
  weeklyReport,
  voiceChannel,
  hostedEvents,
  roles,
  roleMessageContent,
  commandEmojis,
  commandMessages,
  serverId,
  developersId,
} = serverConfig;
// voting 這一塊在舊版是 `voting: voting`（整包當一個 key），不是展開。
export const voting = votingJson;
export const { suggestion } = suggestionJson;
export const { levelSystem, coinSystem, twitchSync, xpEvents } = levelJson;
export const { freeGames } = freeGamesJson;
export const { twitch } = twitchJson;
export const { casino } = casinoJson;
export const { shop } = shopJson;
export const { welfareSystem } = welfareJson;
export const { questSystem } = questsJson;
export const { stockSystem } = stocksJson;
export const { stockEventConfig } = stockEventsJson;
export const { recommendation } = recommendationJson;
export const { presence } = presenceJson;
export const { inviteSystem } = inviteJson;
export const { welcomeSystem } = welcomeJson;
export const { mining } = miningJson;
export const { work } = workJson;
export const { craft } = craftJson;
export const { dungeon } = dungeonJson;
export const { gift } = giftJson;
export const { twitchPerks } = twitchPerksJson;
export const { boosterPerks } = boosterPerksJson;
export const { gameTitles } = titlesJson;
export const { donation } = donationJson;
export const { eventSystem } = eventsJson;
export const { eventFundraise } = eventFundraiseJson;
export const { randomEncounters } = encountersJson;
export const { marketplace } = marketplaceJson;
export const { fishing } = fishingJson;
export const { farming } = farmingJson;
export const { barter } = barterJson;
export const { treasureMap } = treasureMapJson;
export const { coinHistory } = coinHistoryJson;
export const { boss } = bossJson;
export const { guildClub } = guildClubJson;
export const { guildWarehouse } = guildWarehouseJson;
export const { guildForge } = guildForgeJson;
export const { guildBuildings } = guildBuildingsJson;
export const { guildBanquet } = guildBanquetJson;
export const { worldEvents } = worldEventsJson;
export { survey };
export const { gameRoom } = gameRoomJson;
export const { rssWeeklySchedule } = rssWeeklyScheduleJson;
export const { theft } = theftJson;
export const { bank } = bankJson;
export const { countdown } = countdownJson;
export const { reminder } = reminderJson;
export const { dbMaintenance } = dbMaintenanceJson;
export const { maintenance } = maintenanceJson;
export const { share } = shareJson;
export const { support } = supportJson;
export const { kobo99 } = kobo99Json;
export const { town } = townJson;
export const { comeback } = comebackJson;
export const { townGate } = townGateJson;
export const { guildSettings } = guildSettingsJson;
export const { scheduledPosts } = scheduledPostsJson;
