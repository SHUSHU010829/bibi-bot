import type { Client } from "discord.js";
import type { Db } from "mongodb";
import type { BarterListing, BingoHallCardDoc, BingoHallRoundDoc, BlackjackGameDoc, BossDamageLogDoc, BossEventDoc, BossPlayerStatDoc, BossSummonStateDoc, CaravanDoc, CasinoHoldemGameDoc, CasinoLastBetDoc, ChannelActivity, CoinDepositDoc, CoinTransaction, CommandStat, CommissionDoc, CooldownReminderDoc, CountdownDoc, CounterDoc, CrashGameDoc, CreditFlagDoc, CreditProfileDoc, DonationRecordDoc, DonationSessionDoc, DragonGateGameDoc, DuelGame, DungeonRun, EventFundDonationDoc, ExpeditionDoc, FarmPlotDoc, FishLog, FoodDoc, FreeGamePushedDoc, GoldDepositDoc, GoldHoldingDoc, GuildClub, GuildClubApplication, GuildClubContribution, GuildClubInvitation, GuildClubLog, GuildClubMember, GuildClubQuestClaim, GuildSettingsDoc, GuildWarehouseDaily, GuildWarehouseLog, GuildWarehouseRow, HiloGameDoc, HorseRaceGameDoc, HostedEventDoc, InviteCacheDoc, InviteRecordDoc, JackpotPoolDoc, KenoGameDoc, Kobo99WeekDoc, LevelRole, LevelTransaction, LoanDoc, LotteryDrawDoc, LotterySubscriptionDoc, LotteryTicketDoc, LotteryWheelDoc, MarketListing, MarketSale, MarketplaceMail, MessageStat, MineLog, MinesGameDoc, MiningProfileDoc, NotifySettingsDoc, OreMarketPriceDoc, PendingTransfer, PokerGameDoc, QuestAssignment, QuestProgress, QuestSettings, QuizGameDoc, RecommendationDoc, RedPacketGameDoc, ReminderDoc, ReminderJobDoc, RolePanelsDoc, RussianRouletteGameDoc, ScratchGameDoc, ServerFlagDoc, ShopRoleCacheDoc, ShopTransactionDoc, SortieTripDoc, StockBroadcastDoc, StockEventDefDoc, StockEventDoc, StockInsiderTipDoc, StockKingHistoryDoc, StockMarketDoc, StockPriceDoc, StockShortDoc, StockTransactionDoc, StockTreasuryDoc, SuggestionPanelsDoc, SupportKeyDoc, SupportReportDoc, SupportTakeoverDoc, SwordBreakDoc, TheftLogDoc, TheftProfileDoc, TowerGameDoc, TownProfileDoc, TwitchLiveStateDoc, TwitchScoreFlushDoc, UnmatchedDonationDoc, UserCoinsDoc, UserInventoryDoc, UserLevelsDoc, UserPortfolioDoc, UserSettingsDoc, VoiceSession, VoiceStat, VotingProposalDoc, WantedDoc, WorkProfileDoc, WorldEventAnnouncement, WorldEventContribution, WorldEventDoc, FeastDoc, FeastSlotDoc, GuildShopPurchaseDoc } from "../types/db";

// 只負責「宣告 collection + 掛到 client」。索引與一次性資料修補在 ./indexes.ts，
// 連線本身在 events/ready/connectDb.ts。
export function declareCollections(client: Client, database: Db) {
  const collection = database.collection<FoodDoc>("FoodList");
  const gaslightCollection = database.collection("GaslightPost");

  // Statbot collections
  const messageStatsCollection = database.collection<MessageStat>("MessageStats");
  const voiceStatsCollection = database.collection<VoiceStat>("VoiceStats");
  const channelActivityCollection = database.collection<ChannelActivity>("ChannelActivity");

  // Voting system collection
  const votingProposalsCollection = database.collection<VotingProposalDoc>("VotingProposals");

  // Role panels collection (遊戲身份組面板設定)
  const rolePanelsCollection = database.collection<RolePanelsDoc>("RolePanels");

  // Suggestion panels collection (建議系統面板設定 + 排程刪除)
  const suggestionPanelsCollection = database.collection<SuggestionPanelsDoc>("SuggestionPanels");

  // 喜加一 (限免) 推播去重
  const freeGamesCollection = database.collection<FreeGamePushedDoc>("FreeGamesPushed");

  // Kobo 每日 99 書單（每週一份）+ 每日推播紀錄
  const kobo99WeeksCollection = database.collection<Kobo99WeekDoc>("Kobo99Weeks");
  // Readmoo 每日 99 書單（結構同 Kobo99Weeks）
  const readmoo99WeeksCollection = database.collection<Kobo99WeekDoc>("Readmoo99Weeks");

  // 等級系統 collections
  const userLevelsCollection = database.collection<UserLevelsDoc>("UserLevels");
  const levelTransactionsCollection = database.collection<LevelTransaction>("LevelTransactions");
  const dailyCheckinCollection = database.collection("DailyCheckin");
  const levelRolesCollection = database.collection<LevelRole>("LevelRoles");
  const voiceSessionsCollection = database.collection<VoiceSession>("VoiceSessions");

  // 金幣系統 collections
  const userCoinsCollection = database.collection<UserCoinsDoc>("UserCoins");
  const coinTransactionsCollection = database.collection<CoinTransaction>("CoinTransactions");

  // 21 點對局狀態（in-flight + 結算後保留一段時間）
  const blackjackGamesCollection = database.collection<BlackjackGameDoc>("BlackjackGames");

  // HI-LO 對局狀態
  const hiloGamesCollection = database.collection<HiloGameDoc>("HiloGames");

  // 爬塔對局狀態
  const towerGamesCollection = database.collection<TowerGameDoc>("TowerGames");

  // 踩地雷對局狀態
  const minesGamesCollection = database.collection<MinesGameDoc>("MinesGames");

  // 刮刮樂對局狀態
  const scratchGamesCollection = database.collection<ScratchGameDoc>("ScratchGames");

  // 尋寶（Keno）對局狀態
  const kenoGamesCollection = database.collection<KenoGameDoc>("KenoGames");

  // 射龍門對局狀態
  const dragonGateGamesCollection = database.collection<DragonGateGameDoc>("DragonGateGames");

  // 火箭（Crash）對局紀錄（每局獨立，純歷史用）
  const crashGamesCollection = database.collection<CrashGameDoc>("CrashGames");

  // 輪盤對局狀態
  const rouletteGamesCollection = database.collection("RouletteGames");

  // 德州撲克牌桌狀態（多人，channel-scoped）
  const pokerGamesCollection = database.collection<PokerGameDoc>("PokerGames");

  // 賽馬牌桌狀態（多人，channel-scoped 售票 → 開賽 → 結算）
  const horseRaceGamesCollection = database.collection<HorseRaceGameDoc>("HorseRaceGames");

  // 單人德州撲克（Casino Hold'em）對局狀態
  const casinoHoldemGamesCollection = database.collection<CasinoHoldemGameDoc>("CasinoHoldemGames");

  // 搶紅包（channel-scoped，限時搶 → 未搶完退款收尾）
  const redPacketGamesCollection = database.collection<RedPacketGameDoc>("RedPacketGames");

  // 俄羅斯輪盤牌桌（channel-scoped 等候 → 開轉結算）
  const russianRouletteGamesCollection = database.collection<RussianRouletteGameDoc>("RussianRouletteGames");

  // 賓果大廳：排程式群組賓果（場次 + 卡片）
  const bingoHallRoundsCollection = database.collection<BingoHallRoundDoc>("BingoHallRounds");
  const bingoHallCardsCollection = database.collection<BingoHallCardDoc>("BingoHallCards");

  // 賭場「再來一局」：每位玩家每款遊戲的上一注參數
  const casinoLastBetsCollection = database.collection<CasinoLastBetDoc>("CasinoLastBets");

  // 商店系統 collections
  const userInventoryCollection = database.collection<UserInventoryDoc>("UserInventory");
  const shopTransactionsCollection = database.collection<ShopTransactionDoc>("ShopTransactions");
  const shopRoleCacheCollection = database.collection<ShopRoleCacheDoc>("ShopRoleCache");

  // Twitch chat 同步去重
  const twitchScoreFlushesCollection = database.collection<TwitchScoreFlushDoc>("TwitchScoreFlushes");

  // Twitch 開台通知狀態 (login → 上次通知過的 streamId)
  const twitchLiveStateCollection = database.collection<TwitchLiveStateDoc>("TwitchLiveState");

  // 樂透系統 collections
  const lotteryDrawsCollection = database.collection<LotteryDrawDoc>("LotteryDraws");
  const lotteryTicketsCollection = database.collection<LotteryTicketDoc>("LotteryTickets");
  const lotterySubscriptionsCollection = database.collection<LotterySubscriptionDoc>("LotterySubscriptions");
  const lotteryWheelsCollection = database.collection<LotteryWheelDoc>("LotteryWheels");

  // 拉霸 jackpot 累積彩池（每 guild 一筆）
  const jackpotPoolCollection = database.collection<JackpotPoolDoc>("JackpotPool");

  // 待收轉帳 / 贈送（收帳者可拒收，24 小時未答覆自動退回，收下才真正扣款/扣物）
  const pendingTransfersCollection = database.collection<PendingTransfer>("PendingTransfers");

  // 定期存款
  const coinDepositsCollection = database.collection<CoinDepositDoc>("CoinDeposits");

  // 銀行系統：信用分、黃金存摺、黃金定存、活期存款、貸款
  const creditProfilesCollection = database.collection<CreditProfileDoc>("CreditProfiles");
  const goldHoldingsCollection = database.collection<GoldHoldingDoc>("GoldHoldings");
  const goldDepositsCollection = database.collection<GoldDepositDoc>("GoldDeposits");
  const savingsAccountsCollection = database.collection("SavingsAccounts");
  const loansCollection = database.collection<LoanDoc>("Loans");
  const creditFlagsCollection = database.collection<CreditFlagDoc>("CreditFlags");

  // 救濟金領取紀錄（連續天數、最後領取日期）
  const welfareClaimsCollection = database.collection("WelfareClaims");

  // 任務進度（每日/每週任務的進度與領取狀態）
  const questProgressCollection = database.collection<QuestProgress>("QuestProgress");

  // 任務通知偏好（每位玩家的「完成 DM 通知」開關）
  const questSettingsCollection = database.collection<QuestSettings>("QuestSettings");

  // 全服永久旗標（例：主線活動達標後解鎖深層礦脈）。不是會過期的 buff，
  // 所以不放 WorldEvents，獨立一張 (guildId, key) 唯一的小表。
  const serverFlagsCollection = database.collection<ServerFlagDoc>("ServerFlags");

  // 任務指派（每位玩家每期被隨機指派的任務清單 + 重抽/跳過額度）
  const questAssignmentsCollection = database.collection<QuestAssignment>("QuestAssignments");

  // 經濟健康快照（每日聚合，用於通膨追蹤）
  const economySnapshotsCollection = database.collection("EconomySnapshots");

  // 成員自辦活動 collections
  const hostedEventsCollection = database.collection<HostedEventDoc>("HostedEvents");
  const eventFundDonationsCollection = database.collection<EventFundDonationDoc>("EventFundDonations");

  // 有獎問答
  const quizGamesCollection = database.collection<QuizGameDoc>("QuizGames");

  // 推薦頻道紀錄（餐廳/酒吧/飲料/娛樂）
  const recommendationsCollection = database.collection<RecommendationDoc>("Recommendations");

  // 邀請追蹤 collections
  const inviteCacheCollection = database.collection<InviteCacheDoc>("InviteCache");
  const inviteRecordsCollection = database.collection<InviteRecordDoc>("InviteRecords");

  // 股市系統 collections
  const stockMarketCollection = database.collection<StockMarketDoc>("StockMarket");
  const stockPricesCollection = database.collection<StockPriceDoc>("StockPrices");
  const userPortfolioCollection = database.collection<UserPortfolioDoc>("UserPortfolio");
  const stockTransactionsCollection = database.collection<StockTransactionDoc>("StockTransactions");
  const stockEventsCollection = database.collection<StockEventDoc>("StockEvents");
  const stockEventDefsCollection = database.collection<StockEventDefDoc>("StockEventDefs");
  const stockBroadcastCollection = database.collection<StockBroadcastDoc>("StockBroadcast");
  const stockShortsCollection = database.collection<StockShortDoc>("StockShorts");
  const stockTreasuryCollection = database.collection<StockTreasuryDoc>("StockTreasury");
  const stockInsiderTipsCollection = database.collection<StockInsiderTipDoc>("StockInsiderTips");
  const stockKingHistoryCollection = database.collection<StockKingHistoryDoc>("StockKingHistory");

  // 挖礦系統 collections
  const miningProfilesCollection = database.collection<MiningProfileDoc>("MiningProfiles");
  const mineLogsCollection = database.collection<MineLog>("MineLogs");

  // 釣魚系統 collections（Phase S4）
  const fishLogsCollection = database.collection<FishLog>("FishLogs");

  // 農場系統 collections（Phase D）
  const farmPlotsCollection = database.collection<FarmPlotDoc>("FarmPlots");

  // BOSS 共鬥系統 collections（Phase C）
  const bossEventsCollection = database.collection<BossEventDoc>("BossEvents");
  const bossDamageLogsCollection = database.collection<BossDamageLogDoc>("BossDamageLogs");
  const bossSummonStateCollection = database.collection<BossSummonStateDoc>("BossSummonState");
  // 每場 × 每位玩家的輸出紀錄（user_id=null 為場次摘要列），血量預估的資料來源
  const bossPlayerStatsCollection = database.collection<BossPlayerStatDoc>("BossPlayerStats");

  // 公會系統 collections（Phase A）
  const guildsClubCollection = database.collection<GuildClub>("GuildsClub");
  const guildClubMembersCollection = database.collection<GuildClubMember>("GuildClubMembers");
  const guildClubLogsCollection = database.collection<GuildClubLog>("GuildClubLogs");
  const guildClubInvitationsCollection = database.collection<GuildClubInvitation>("GuildClubInvitations");
  const guildClubApplicationsCollection = database.collection<GuildClubApplication>("GuildClubApplications");
  const guildClubQuestClaimsCollection = database.collection<GuildClubQuestClaim>("GuildClubQuestClaims");
  const guildClubContributionsCollection = database.collection<GuildClubContribution>("GuildClubContributions");
  const guildClubWarehouseCollection = database.collection<GuildWarehouseRow>("GuildClubWarehouse");
  const guildClubWarehouseLogsCollection = database.collection<GuildWarehouseLog>("GuildClubWarehouseLogs");
  const guildClubWarehouseDailyCollection = database.collection<GuildWarehouseDaily>("GuildClubWarehouseDaily");

  // 世界事件 collections（全服共同目標）
  const worldEventsCollection = database.collection<WorldEventDoc>("WorldEvents");
  const worldEventContributionsCollection = database.collection<WorldEventContribution>("WorldEventContributions");
  const worldEventAnnouncementsCollection = database.collection<WorldEventAnnouncement>("WorldEventAnnouncements");

  // 打工系統 collection（記每位玩家的打工冷卻）
  const workProfilesCollection = database.collection<WorkProfileDoc>("WorkProfiles");

  // 地下城決鬥對局狀態
  const duelGamesCollection = database.collection<DuelGame>("DuelGames");

  // 盜賊系統 collections（惡名/防身狀態、通緝榜、竊案紀錄）
  const theftProfilesCollection = database.collection<TheftProfileDoc>("TheftProfiles");
  const wantedListCollection = database.collection<WantedDoc>("WantedList");
  const theftLogsCollection = database.collection<TheftLogDoc>("TheftLogs");

  // 逼逼鎮：行動力等新版玩法的玩家狀態，(userId, guildId) 唯一
  const townProfilesCollection = database.collection<TownProfileDoc>("TownProfiles");
  const sortieTripsCollection = database.collection<SortieTripDoc>("SortieTrips");
  const commissionsCollection = database.collection<CommissionDoc>("Commissions");
  const caravansCollection = database.collection<CaravanDoc>("Caravans");
  const expeditionsCollection = database.collection<ExpeditionDoc>("Expeditions");

  // 公會商店每週個人購買量、我請客的宴席與檔期
  const guildShopPurchasesCollection = database.collection<GuildShopPurchaseDoc>("GuildShopPurchases");
  const feastsCollection = database.collection<FeastDoc>("Feasts");
  const feastSlotsCollection = database.collection<FeastSlotDoc>("FeastSlots");

  // 地下城戰鬥紀錄（Phase H+ 多回合 HP 戰鬥日誌）：30 天 TTL
  const dungeonRunsCollection = database.collection<DungeonRun>("DungeonRuns");

  // 傳說之劍斷裂紀錄（雙週斷劍榜資料源）：TTL 由 swordBreaker.breakLogTtlDays 設
  const swordBreaksCollection = database.collection<SwordBreakDoc>("SwordBreaks");

  // 市集掛單（擺攤/換礦/徵求/競標）
  const marketListingsCollection = database.collection<MarketListing>("MarketListings");

  // 交易所掛單（玩家對玩家物物交換）
  const barterListingsCollection = database.collection<BarterListing>("BarterListings");

  // 市集 / 交易所退款信箱：背包滿時退回的礦石暫存在此
  const marketplaceMailboxCollection = database.collection<MarketplaceMail>("MarketplaceMailbox");

  // 市集成交樣本（算近期單價中位數，供反洗幣溢價偵測）
  const marketSalesCollection = database.collection<MarketSale>("MarketSales");

  // 打工 / 挖礦到點通知訂閱
  const cooldownRemindersCollection = database.collection<CooldownReminderDoc>("CooldownReminders");

  // 通知總開關（master switch）：(userId, guildId) 唯一
  const notifySettingsCollection = database.collection<NotifySettingsDoc>("NotifySettings");

  // 礦石每日市價（Phase F）：一天一份 doc，date 為 YYYYMMDD
  const oreMarketPricesCollection = database.collection<OreMarketPriceDoc>("OreMarketPrices");

  // 限時活動公告去重（Phase S5）：(eventId, phase, occurrence) 唯一，避免每分鐘掃描重發
  const eventAnnouncementsCollection = database.collection("EventAnnouncements");

  // 抖內系統 collections（與 bibi-website 共用，website 唯讀）
  const donationSessionsCollection = database.collection<DonationSessionDoc>("DonationSessions");
  const donationRecordsCollection = database.collection<DonationRecordDoc>("DonationRecords");
  const unmatchedDonationsCollection = database.collection<UnmatchedDonationDoc>("UnmatchedDonations");

  // Dashboard 稽核日誌：所有 admin API 寫入操作都會留一筆
  const dashboardAuditLogCollection = database.collection("DashboardAuditLog");

  // Cron 任務執行紀錄（withCronLog 寫入）
  const cronJobLogCollection = database.collection("CronJobLog");

  // 使用者個人偏好（公開資料 opt-in 等）
  const guildSettingsCollection = database.collection<GuildSettingsDoc>("GuildSettings");

  // 客服：各伺服器自己的 API 金鑰（加密）、票務整理出的問題回報
  const supportKeysCollection = database.collection<SupportKeyDoc>("SupportKeys");
  const supportReportsCollection = database.collection<SupportReportDoc>("SupportReports");
  const supportTakeoversCollection = database.collection<SupportTakeoverDoc>("SupportTakeovers");
  const userSettingsCollection = database.collection<UserSettingsDoc>("UserSettings");

  // 指令使用量統計（每 10 分鐘批次 flush，純粹用來看哪些指令冷門可合併）
  const commandStatsCollection = database.collection<CommandStat>("CommandStats");

  // 玩家問卷調查回應（每位玩家每 guild 一筆）
  const surveyResponsesCollection = database.collection("SurveyResponses");

  // 遊戲房討論串（/開房）：threadId 唯一，open 狀態載入記憶體快取
  const gameRoomsCollection = database.collection("GameRooms");

  // 通用流水號計數器（_id 例：gameRoom:<guildId>）
  const countersCollection = database.collection<CounterDoc>("Counters");

  // 周表 RSS 已貼文記錄（避免同一篇貼文重複貼到同一個 thread）
  const rssWeeklyPostsCollection = database.collection("RssWeeklyPosts");

  // 日期倒數提醒（管理員設定，里程碑天數自動播報）
  const countdownsCollection = database.collection<CountdownDoc>("Countdowns");

  // 提醒事項（/提醒）：提醒本體 + 排好的單次私訊任務
  const remindersCollection = database.collection<ReminderDoc>("Reminders");
  const reminderJobsCollection = database.collection<ReminderJobDoc>("ReminderJobs");

  client.database = database;
  client.collection = collection;
  client.gaslightCollection = gaslightCollection;
  client.messageStatsCollection = messageStatsCollection;
  client.voiceStatsCollection = voiceStatsCollection;
  client.channelActivityCollection = channelActivityCollection;
  client.votingProposalsCollection = votingProposalsCollection;
  client.rolePanelsCollection = rolePanelsCollection;
  client.suggestionPanelsCollection = suggestionPanelsCollection;
  client.freeGamesCollection = freeGamesCollection;
  client.kobo99WeeksCollection = kobo99WeeksCollection;
  client.readmoo99WeeksCollection = readmoo99WeeksCollection;
  client.userLevelsCollection = userLevelsCollection;
  client.levelTransactionsCollection = levelTransactionsCollection;
  client.dailyCheckinCollection = dailyCheckinCollection;
  client.levelRolesCollection = levelRolesCollection;
  client.voiceSessionsCollection = voiceSessionsCollection;
  client.userCoinsCollection = userCoinsCollection;
  client.coinTransactionsCollection = coinTransactionsCollection;
  client.blackjackGamesCollection = blackjackGamesCollection;
  client.hiloGamesCollection = hiloGamesCollection;
  client.towerGamesCollection = towerGamesCollection;
  client.minesGamesCollection = minesGamesCollection;
  client.scratchGamesCollection = scratchGamesCollection;
  client.kenoGamesCollection = kenoGamesCollection;
  client.dragonGateGamesCollection = dragonGateGamesCollection;
  client.crashGamesCollection = crashGamesCollection;
  client.rouletteGamesCollection = rouletteGamesCollection;
  client.pokerGamesCollection = pokerGamesCollection;
  client.horseRaceGamesCollection = horseRaceGamesCollection;
  client.casinoHoldemGamesCollection = casinoHoldemGamesCollection;
  client.redPacketGamesCollection = redPacketGamesCollection;
  client.russianRouletteGamesCollection = russianRouletteGamesCollection;
  client.bingoHallRoundsCollection = bingoHallRoundsCollection;
  client.bingoHallCardsCollection = bingoHallCardsCollection;
  client.casinoLastBetsCollection = casinoLastBetsCollection;
  client.twitchScoreFlushesCollection = twitchScoreFlushesCollection;
  client.twitchLiveStateCollection = twitchLiveStateCollection;
  client.userInventoryCollection = userInventoryCollection;
  client.shopTransactionsCollection = shopTransactionsCollection;
  client.shopRoleCacheCollection = shopRoleCacheCollection;
  client.lotteryDrawsCollection = lotteryDrawsCollection;
  client.lotteryTicketsCollection = lotteryTicketsCollection;
  client.lotterySubscriptionsCollection = lotterySubscriptionsCollection;
  client.lotteryWheelsCollection = lotteryWheelsCollection;
  client.jackpotPoolCollection = jackpotPoolCollection;
  client.pendingTransfersCollection = pendingTransfersCollection;
  client.coinDepositsCollection = coinDepositsCollection;
  client.creditProfilesCollection = creditProfilesCollection;
  client.goldHoldingsCollection = goldHoldingsCollection;
  client.goldDepositsCollection = goldDepositsCollection;
  client.savingsAccountsCollection = savingsAccountsCollection;
  client.loansCollection = loansCollection;
  client.creditFlagsCollection = creditFlagsCollection;
  client.welfareClaimsCollection = welfareClaimsCollection;
  client.questProgressCollection = questProgressCollection;
  client.questSettingsCollection = questSettingsCollection;
  client.serverFlagsCollection = serverFlagsCollection;
  client.questAssignmentsCollection = questAssignmentsCollection;
  client.economySnapshotsCollection = economySnapshotsCollection;
  client.hostedEventsCollection = hostedEventsCollection;
  client.eventFundDonationsCollection = eventFundDonationsCollection;
  client.quizGamesCollection = quizGamesCollection;
  client.stockMarketCollection = stockMarketCollection;
  client.stockPricesCollection = stockPricesCollection;
  client.userPortfolioCollection = userPortfolioCollection;
  client.stockTransactionsCollection = stockTransactionsCollection;
  client.stockEventsCollection = stockEventsCollection;
  client.stockEventDefsCollection = stockEventDefsCollection;
  client.stockBroadcastCollection = stockBroadcastCollection;
  client.stockShortsCollection = stockShortsCollection;
  client.stockTreasuryCollection = stockTreasuryCollection;
  client.stockInsiderTipsCollection = stockInsiderTipsCollection;
  client.stockKingHistoryCollection = stockKingHistoryCollection;
  client.recommendationsCollection = recommendationsCollection;
  client.inviteCacheCollection = inviteCacheCollection;
  client.inviteRecordsCollection = inviteRecordsCollection;
  client.miningProfilesCollection = miningProfilesCollection;
  client.mineLogsCollection = mineLogsCollection;
  client.fishLogsCollection = fishLogsCollection;
  client.farmPlotsCollection = farmPlotsCollection;
  client.bossEventsCollection = bossEventsCollection;
  client.bossDamageLogsCollection = bossDamageLogsCollection;
  client.bossSummonStateCollection = bossSummonStateCollection;
  client.bossPlayerStatsCollection = bossPlayerStatsCollection;
  client.guildsClubCollection = guildsClubCollection;
  client.guildClubMembersCollection = guildClubMembersCollection;
  client.guildClubLogsCollection = guildClubLogsCollection;
  client.guildClubInvitationsCollection = guildClubInvitationsCollection;
  client.guildClubApplicationsCollection = guildClubApplicationsCollection;
  client.guildClubQuestClaimsCollection = guildClubQuestClaimsCollection;
  client.guildClubContributionsCollection = guildClubContributionsCollection;
  client.guildClubWarehouseCollection = guildClubWarehouseCollection;
  client.guildClubWarehouseLogsCollection = guildClubWarehouseLogsCollection;
  client.guildClubWarehouseDailyCollection = guildClubWarehouseDailyCollection;
  client.worldEventsCollection = worldEventsCollection;
  client.worldEventContributionsCollection = worldEventContributionsCollection;
  client.worldEventAnnouncementsCollection = worldEventAnnouncementsCollection;
  client.workProfilesCollection = workProfilesCollection;
  client.duelGamesCollection = duelGamesCollection;
  client.theftProfilesCollection = theftProfilesCollection;
  client.wantedListCollection = wantedListCollection;
  client.theftLogsCollection = theftLogsCollection;
  client.townProfilesCollection = townProfilesCollection;
  client.sortieTripsCollection = sortieTripsCollection;
  client.commissionsCollection = commissionsCollection;
  client.caravansCollection = caravansCollection;
  client.guildShopPurchasesCollection = guildShopPurchasesCollection;
  client.feastsCollection = feastsCollection;
  client.feastSlotsCollection = feastSlotsCollection;
  client.expeditionsCollection = expeditionsCollection;
  client.dungeonRunsCollection = dungeonRunsCollection;
  client.swordBreaksCollection = swordBreaksCollection;
  client.marketListingsCollection = marketListingsCollection;
  client.barterListingsCollection = barterListingsCollection;
  client.marketplaceMailboxCollection = marketplaceMailboxCollection;
  client.marketSalesCollection = marketSalesCollection;
  client.cooldownRemindersCollection = cooldownRemindersCollection;
  client.notifySettingsCollection = notifySettingsCollection;
  client.oreMarketPricesCollection = oreMarketPricesCollection;
  client.eventAnnouncementsCollection = eventAnnouncementsCollection;
  client.donationSessionsCollection = donationSessionsCollection;
  client.donationRecordsCollection = donationRecordsCollection;
  client.unmatchedDonationsCollection = unmatchedDonationsCollection;
  client.dashboardAuditLogCollection = dashboardAuditLogCollection;
  client.cronJobLogCollection = cronJobLogCollection;
  client.guildSettingsCollection = guildSettingsCollection;
  client.supportKeysCollection = supportKeysCollection;
  client.supportReportsCollection = supportReportsCollection;
  client.supportTakeoversCollection = supportTakeoversCollection;
  client.userSettingsCollection = userSettingsCollection;
  client.commandStatsCollection = commandStatsCollection;
  client.surveyResponsesCollection = surveyResponsesCollection;
  client.gameRoomsCollection = gameRoomsCollection;
  client.countersCollection = countersCollection;
  client.rssWeeklyPostsCollection = rssWeeklyPostsCollection;
  client.countdownsCollection = countdownsCollection;
  client.remindersCollection = remindersCollection;
  client.reminderJobsCollection = reminderJobsCollection;

  return {
    collection, gaslightCollection, messageStatsCollection, voiceStatsCollection,
    channelActivityCollection, votingProposalsCollection, rolePanelsCollection,
    suggestionPanelsCollection, freeGamesCollection, kobo99WeeksCollection,
    readmoo99WeeksCollection, userLevelsCollection, levelTransactionsCollection,
    dailyCheckinCollection, levelRolesCollection, voiceSessionsCollection, userCoinsCollection,
    coinTransactionsCollection, blackjackGamesCollection, hiloGamesCollection,
    towerGamesCollection, minesGamesCollection, scratchGamesCollection, kenoGamesCollection,
    dragonGateGamesCollection, crashGamesCollection, rouletteGamesCollection,
    pokerGamesCollection, horseRaceGamesCollection, casinoHoldemGamesCollection,
    redPacketGamesCollection, russianRouletteGamesCollection, bingoHallRoundsCollection,
    bingoHallCardsCollection, casinoLastBetsCollection, userInventoryCollection,
    shopTransactionsCollection, shopRoleCacheCollection, twitchScoreFlushesCollection,
    twitchLiveStateCollection, lotteryDrawsCollection, lotteryTicketsCollection,
    lotterySubscriptionsCollection, lotteryWheelsCollection, jackpotPoolCollection,
    pendingTransfersCollection, coinDepositsCollection, creditProfilesCollection,
    goldHoldingsCollection, goldDepositsCollection, savingsAccountsCollection, loansCollection,
    creditFlagsCollection, welfareClaimsCollection, questProgressCollection,
    questSettingsCollection, serverFlagsCollection, questAssignmentsCollection,
    economySnapshotsCollection, hostedEventsCollection, eventFundDonationsCollection,
    quizGamesCollection, recommendationsCollection, inviteCacheCollection,
    inviteRecordsCollection, stockMarketCollection, stockPricesCollection,
    userPortfolioCollection, stockTransactionsCollection, stockEventsCollection,
    stockEventDefsCollection, stockBroadcastCollection, stockShortsCollection,
    stockTreasuryCollection, stockInsiderTipsCollection, stockKingHistoryCollection,
    miningProfilesCollection, mineLogsCollection, fishLogsCollection, farmPlotsCollection,
    bossEventsCollection, bossDamageLogsCollection, bossSummonStateCollection,
    bossPlayerStatsCollection, guildsClubCollection, guildClubMembersCollection,
    guildClubLogsCollection, guildClubInvitationsCollection, guildClubApplicationsCollection,
    guildClubQuestClaimsCollection, guildClubContributionsCollection,
    guildClubWarehouseCollection, guildClubWarehouseLogsCollection,
    guildClubWarehouseDailyCollection, worldEventsCollection,
    worldEventContributionsCollection, worldEventAnnouncementsCollection,
    workProfilesCollection, duelGamesCollection, theftProfilesCollection, wantedListCollection,
    theftLogsCollection, dungeonRunsCollection, swordBreaksCollection,
    townProfilesCollection,
    sortieTripsCollection,
    commissionsCollection,
    caravansCollection,
    expeditionsCollection,
    guildShopPurchasesCollection, feastsCollection, feastSlotsCollection,
    marketListingsCollection, barterListingsCollection, marketplaceMailboxCollection,
    marketSalesCollection, cooldownRemindersCollection, notifySettingsCollection,
    oreMarketPricesCollection, eventAnnouncementsCollection, donationSessionsCollection,
    donationRecordsCollection, unmatchedDonationsCollection, dashboardAuditLogCollection,
    cronJobLogCollection, userSettingsCollection, commandStatsCollection,
    guildSettingsCollection, supportKeysCollection, supportReportsCollection, supportTakeoversCollection,
    surveyResponsesCollection, gameRoomsCollection, countersCollection,
    rssWeeklyPostsCollection, countdownsCollection, remindersCollection,
    reminderJobsCollection,
  };
}

export type DbCollections = ReturnType<typeof declareCollections>;
