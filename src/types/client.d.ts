// discord.js 的 Client 模組擴充：connectDb 在 ready 時把所有 collection 掛到 client 上，
// 全專案靠 client.xxxCollection 存取資料（2,158 處 / 339 檔）。這個檔案讓那些存取點
// 全部有型別與自動補全，而且不用改動任何一行業務程式碼。
//
// 這些屬性宣告為「必填」而非 optional，是刻意的決定（見 docs/TYPESCRIPT_MIGRATION_PLAN.md §6.1）：
//   - connectDb 在缺 MONGO_URI 時 fail fast（process.exit），不再半殘執行
//   - httpServer 在 collection 尚未掛上前，碰 DB 的路由一律回 503
// 所以「collection 是 undefined」這個狀態在正常執行期不存在，型別不需要替它說謊。
//
// 型別標註進度：目前 4 個最熱的 collection 有 document interface，其餘先掛 Document。
// 轉換各 feature 時再補上對應的 interface（見 §10 進度表）。

import type { Collection, Db, Document } from "mongodb";
import type {
  CommandStat,
  RolePanelsDoc,
  SuggestionPanelsDoc,
  SupportKeyDoc,
  SupportReportDoc, SupportTakeoverDoc,
  VoiceSession,
  RecommendationDoc,
  FreeGamePushedDoc,
  TwitchLiveStateDoc,
  InviteCacheDoc,
  InviteRecordDoc,
  Kobo99WeekDoc,
  CooldownReminderDoc,
  NotifySettingsDoc,
  ReminderDoc,
  ReminderJobDoc,
  GuildSettingsDoc,
  UserSettingsDoc,
  FoodDoc,
  QuizGameDoc,
  CountdownDoc,
  EventFundDonationDoc,
  HostedEventDoc,
  MiningProfileDoc,
  UserCoinsDoc,
  UserLevelsDoc,
  CoinTransaction,
  CoinDepositDoc,
  CreditProfileDoc,
  CreditFlagDoc,
  GoldDepositDoc,
  GoldHoldingDoc,
  LoanDoc,
  ShopRoleCacheDoc,
  ShopTransactionDoc,
  UserInventoryDoc,
  MarketSale,
  MarketListing,
  BarterListing,
  OreMarketPriceDoc,
  FarmPlotDoc,
  WorldEventDoc,
  WorldEventContribution,
  WorldEventAnnouncement,
  ServerFlagDoc,
  MarketplaceMail,
  PendingTransfer,
  MineLog,
  DuelGame,
  DungeonRun,
  FishLog,
  GuildClub,
  GuildClubMember,
  GuildClubLog,
  GuildClubApplication,
  GuildClubInvitation,
  GuildClubQuestClaim,
  GuildClubContribution,
  GuildWarehouseRow,
  GuildWarehouseDaily,
  GuildWarehouseLog,
  StockMarketDoc,
  StockPriceDoc,
  UserPortfolioDoc,
  StockTransactionDoc,
  StockEventDoc,
  StockEventDefDoc,
  StockBroadcastDoc,
  StockShortDoc,
  StockTreasuryDoc,
  StockInsiderTipDoc,
  StockKingHistoryDoc,
  SwordBreakDoc,
  LevelRole,
  LevelTransaction,
  QuestProgress,
  QuestAssignment,
  QuestSettings,
  MessageStat,
  VoiceStat,
  ChannelActivity,
  BossEventDoc,
  BossDamageLogDoc,
  BossPlayerStatDoc,
  BossSummonStateDoc,
  CounterDoc,
  WantedDoc,
  TheftProfileDoc,
  BlackjackGameDoc,
  CasinoHoldemGameDoc,
  CasinoLastBetDoc,
  PokerGameDoc,
  JackpotPoolDoc,
  DragonGateGameDoc,
  MinesGameDoc,
  TowerGameDoc,
  HiloGameDoc,
  ScratchGameDoc,
  KenoGameDoc,
  CrashGameDoc,
  RedPacketGameDoc,
  RussianRouletteGameDoc,
  BingoHallRoundDoc,
  BingoHallCardDoc,
  HorseRaceGameDoc,
  LotteryTicketDoc,
  LotteryDrawDoc,
  LotterySubscriptionDoc,
  LotteryWheelDoc,
  TheftLogDoc,
  WorkProfileDoc,
  DonationRecordDoc,
  DonationSessionDoc,
  UnmatchedDonationDoc,
  TwitchScoreFlushDoc,
  VotingProposalDoc,
  TownProfileDoc,
  GuildShopPurchaseDoc,
  FeastDoc,
  FeastSlotDoc,
  SortieTripDoc,
  CommissionDoc,
  CaravanDoc,
  ExpeditionDoc,
} from "./db";

/** 語音 XP 的 in-memory session（voiceStateUpdate 延遲建立，非 DB） */
export interface VoiceXpSession {
  userId: string;
  guildId: string;
  channelId?: string;
  username?: string;
  /** 毫秒 timestamp（Date.now()），從 DB 撿回來的舊紀錄可能沒有。 */
  joinedAt?: number;
  [key: string]: unknown;
}

declare module "discord.js" {
  interface Client {
    /** MorningBot database handle（dashboardQueryApi 用它動態取 collection） */
    database: Db;

    /** BarterListings */
    barterListingsCollection: Collection<BarterListing>;
    /** BingoHallCards */
    bingoHallCardsCollection: Collection<BingoHallCardDoc>;
    /** BingoHallRounds */
    bingoHallRoundsCollection: Collection<BingoHallRoundDoc>;
    /** BlackjackGames */
    blackjackGamesCollection: Collection<BlackjackGameDoc>;
    /** BossDamageLogs */
    bossDamageLogsCollection: Collection<BossDamageLogDoc>;
    /** BossEvents */
    bossEventsCollection: Collection<BossEventDoc>;
    /** BossPlayerStats */
    bossPlayerStatsCollection: Collection<BossPlayerStatDoc>;
    /** BossSummonState */
    bossSummonStateCollection: Collection<BossSummonStateDoc>;
    /** CasinoHoldemGames */
    casinoHoldemGamesCollection: Collection<CasinoHoldemGameDoc>;
    /** CasinoLastBets */
    casinoLastBetsCollection: Collection<CasinoLastBetDoc>;
    /** ChannelActivity */
    channelActivityCollection: Collection<ChannelActivity>;
    /** CoinDeposits */
    coinDepositsCollection: Collection<CoinDepositDoc>;
    /** CoinTransactions */
    coinTransactionsCollection: Collection<CoinTransaction>;
    /** FoodList */
    collection: Collection<FoodDoc>;
    /** CommandStats */
    commandStatsCollection: Collection<CommandStat>;
    /** CooldownReminders */
    cooldownRemindersCollection: Collection<CooldownReminderDoc>;
    /** Countdowns */
    countdownsCollection: Collection<CountdownDoc>;
    /** Counters */
    countersCollection: Collection<CounterDoc>;
    /** CrashGames */
    crashGamesCollection: Collection<CrashGameDoc>;
    /** CreditFlags */
    creditFlagsCollection: Collection<CreditFlagDoc>;
    /** CreditProfiles */
    creditProfilesCollection: Collection<CreditProfileDoc>;
    /** CronJobLog */
    cronJobLogCollection: Collection<Document>;
    /** DailyCheckin */
    dailyCheckinCollection: Collection<Document>;
    /** DashboardAuditLog */
    dashboardAuditLogCollection: Collection<Document>;
    /** DonationRecords */
    donationRecordsCollection: Collection<DonationRecordDoc>;
    /** DonationSessions */
    donationSessionsCollection: Collection<DonationSessionDoc>;
    /** DragonGateGames */
    dragonGateGamesCollection: Collection<DragonGateGameDoc>;
    /** DuelGames */
    duelGamesCollection: Collection<DuelGame>;
    /** DungeonRuns */
    dungeonRunsCollection: Collection<DungeonRun>;
    /** EconomySnapshots */
    economySnapshotsCollection: Collection<Document>;
    /** EventAnnouncements */
    eventAnnouncementsCollection: Collection<Document>;
    /** EventFundDonations */
    eventFundDonationsCollection: Collection<EventFundDonationDoc>;
    /** FarmPlots */
    farmPlotsCollection: Collection<FarmPlotDoc>;
    /** FishLogs */
    fishLogsCollection: Collection<FishLog>;
    /** FreeGamesPushed */
    freeGamesCollection: Collection<FreeGamePushedDoc>;
    /** GameRooms */
    gameRoomsCollection: Collection<Document>;
    /** GaslightPost */
    gaslightCollection: Collection<Document>;
    /** GoldDeposits */
    goldDepositsCollection: Collection<GoldDepositDoc>;
    /** GoldHoldings */
    goldHoldingsCollection: Collection<GoldHoldingDoc>;
    /** GuildClubApplications */
    guildClubApplicationsCollection: Collection<GuildClubApplication>;
    /** GuildClubContributions */
    guildClubContributionsCollection: Collection<GuildClubContribution>;
    /** GuildClubInvitations */
    guildClubInvitationsCollection: Collection<GuildClubInvitation>;
    /** GuildClubLogs */
    guildClubLogsCollection: Collection<GuildClubLog>;
    /** GuildClubMembers */
    guildClubMembersCollection: Collection<GuildClubMember>;
    /** GuildClubQuestClaims */
    guildClubQuestClaimsCollection: Collection<GuildClubQuestClaim>;
    /** GuildClubWarehouse */
    guildClubWarehouseCollection: Collection<GuildWarehouseRow>;
    /** GuildClubWarehouseDaily */
    guildClubWarehouseDailyCollection: Collection<GuildWarehouseDaily>;
    /** GuildClubWarehouseLogs */
    guildClubWarehouseLogsCollection: Collection<GuildWarehouseLog>;
    /** GuildsClub */
    guildsClubCollection: Collection<GuildClub>;
    /** GuildSettings */
    guildSettingsCollection: Collection<GuildSettingsDoc>;
    supportKeysCollection: Collection<SupportKeyDoc>;
    supportReportsCollection: Collection<SupportReportDoc>;
    supportTakeoversCollection: Collection<SupportTakeoverDoc>;
    /** HiloGames */
    hiloGamesCollection: Collection<HiloGameDoc>;
    /** HorseRaceGames */
    horseRaceGamesCollection: Collection<HorseRaceGameDoc>;
    /** HostedEvents */
    hostedEventsCollection: Collection<HostedEventDoc>;
    /** InviteCache */
    inviteCacheCollection: Collection<InviteCacheDoc>;
    /** InviteRecords */
    inviteRecordsCollection: Collection<InviteRecordDoc>;
    /** JackpotPool */
    jackpotPoolCollection: Collection<JackpotPoolDoc>;
    /** KenoGames */
    kenoGamesCollection: Collection<KenoGameDoc>;
    /** Kobo99Weeks */
    kobo99WeeksCollection: Collection<Kobo99WeekDoc>;
    /** LevelRoles */
    levelRolesCollection: Collection<LevelRole>;
    /** LevelTransactions */
    levelTransactionsCollection: Collection<LevelTransaction>;
    /** Loans */
    loansCollection: Collection<LoanDoc>;
    /** LotteryDraws */
    lotteryDrawsCollection: Collection<LotteryDrawDoc>;
    /** LotterySubscriptions */
    lotterySubscriptionsCollection: Collection<LotterySubscriptionDoc>;
    /** LotteryTickets */
    lotteryTicketsCollection: Collection<LotteryTicketDoc>;
    /** LotteryWheels */
    lotteryWheelsCollection: Collection<LotteryWheelDoc>;
    /** MarketListings */
    marketListingsCollection: Collection<MarketListing>;
    /** MarketSales */
    marketSalesCollection: Collection<MarketSale>;
    /** MarketplaceMailbox */
    marketplaceMailboxCollection: Collection<MarketplaceMail>;
    /** MessageStats */
    messageStatsCollection: Collection<MessageStat>;
    /** MineLogs */
    mineLogsCollection: Collection<MineLog>;
    /** MinesGames */
    minesGamesCollection: Collection<MinesGameDoc>;
    /** MiningProfiles */
    miningProfilesCollection: Collection<MiningProfileDoc>;
    /** NotifySettings */
    notifySettingsCollection: Collection<NotifySettingsDoc>;
    /** OreMarketPrices */
    oreMarketPricesCollection: Collection<OreMarketPriceDoc>;
    /** PendingTransfers */
    pendingTransfersCollection: Collection<PendingTransfer>;
    /** PokerGames */
    pokerGamesCollection: Collection<PokerGameDoc>;
    /** QuestAssignments */
    questAssignmentsCollection: Collection<QuestAssignment>;
    /** QuestProgress */
    questProgressCollection: Collection<QuestProgress>;
    /** QuestSettings */
    questSettingsCollection: Collection<QuestSettings>;
    /** QuizGames */
    quizGamesCollection: Collection<QuizGameDoc>;
    /** Readmoo99Weeks */
    readmoo99WeeksCollection: Collection<Kobo99WeekDoc>;
    /** Recommendations */
    recommendationsCollection: Collection<RecommendationDoc>;
    /** RedPacketGames */
    redPacketGamesCollection: Collection<RedPacketGameDoc>;
    /** ReminderJobs */
    reminderJobsCollection: Collection<ReminderJobDoc>;
    /** Reminders */
    remindersCollection: Collection<ReminderDoc>;
    /** RolePanels */
    rolePanelsCollection: Collection<RolePanelsDoc>;
    /** RouletteGames */
    rouletteGamesCollection: Collection<Document>;
    /** RssWeeklyPosts */
    rssWeeklyPostsCollection: Collection<Document>;
    /** RussianRouletteGames */
    russianRouletteGamesCollection: Collection<RussianRouletteGameDoc>;
    /** SavingsAccounts */
    savingsAccountsCollection: Collection<Document>;
    /** ScratchGames */
    scratchGamesCollection: Collection<ScratchGameDoc>;
    /** ServerFlags */
    serverFlagsCollection: Collection<ServerFlagDoc>;
    /** ShopRoleCache */
    shopRoleCacheCollection: Collection<ShopRoleCacheDoc>;
    /** ShopTransactions */
    shopTransactionsCollection: Collection<ShopTransactionDoc>;
    /** StockBroadcast */
    stockBroadcastCollection: Collection<StockBroadcastDoc>;
    /** StockEventDefs */
    stockEventDefsCollection: Collection<StockEventDefDoc>;
    /** StockEvents */
    stockEventsCollection: Collection<StockEventDoc>;
    /** StockInsiderTips */
    stockInsiderTipsCollection: Collection<StockInsiderTipDoc>;
    /** StockKingHistory */
    stockKingHistoryCollection: Collection<StockKingHistoryDoc>;
    /** StockMarket */
    stockMarketCollection: Collection<StockMarketDoc>;
    /** StockPrices */
    stockPricesCollection: Collection<StockPriceDoc>;
    /** StockShorts */
    stockShortsCollection: Collection<StockShortDoc>;
    /** StockTransactions */
    stockTransactionsCollection: Collection<StockTransactionDoc>;
    /** StockTreasury */
    stockTreasuryCollection: Collection<StockTreasuryDoc>;
    /** SuggestionPanels */
    suggestionPanelsCollection: Collection<SuggestionPanelsDoc>;
    /** SurveyResponses */
    surveyResponsesCollection: Collection<Document>;
    /** SwordBreaks */
    swordBreaksCollection: Collection<SwordBreakDoc>;
    /** TheftLogs */
    theftLogsCollection: Collection<TheftLogDoc>;
    /** TheftProfiles */
    theftProfilesCollection: Collection<TheftProfileDoc>;
    /** TownProfiles */
    townProfilesCollection: Collection<TownProfileDoc>;
    /** SortieTrips */
    sortieTripsCollection: Collection<SortieTripDoc>;
    /** Commissions */
    commissionsCollection: Collection<CommissionDoc>;
    /** Caravans */
    caravansCollection: Collection<CaravanDoc>;
    expeditionsCollection: Collection<ExpeditionDoc>;
    /** GuildShopPurchases */
    guildShopPurchasesCollection: Collection<GuildShopPurchaseDoc>;
    /** Feasts */
    feastsCollection: Collection<FeastDoc>;
    /** FeastSlots */
    feastSlotsCollection: Collection<FeastSlotDoc>;
    /** TowerGames */
    towerGamesCollection: Collection<TowerGameDoc>;
    /** TwitchLiveState */
    twitchLiveStateCollection: Collection<TwitchLiveStateDoc>;
    /** TwitchScoreFlushes */
    twitchScoreFlushesCollection: Collection<TwitchScoreFlushDoc>;
    /** UnmatchedDonations */
    unmatchedDonationsCollection: Collection<UnmatchedDonationDoc>;
    /** UserCoins */
    userCoinsCollection: Collection<UserCoinsDoc>;
    /** UserInventory */
    userInventoryCollection: Collection<UserInventoryDoc>;
    /** UserLevels */
    userLevelsCollection: Collection<UserLevelsDoc>;
    /** UserPortfolio */
    userPortfolioCollection: Collection<UserPortfolioDoc>;
    /** UserSettings */
    userSettingsCollection: Collection<UserSettingsDoc>;
    /** VoiceSessions */
    voiceSessionsCollection: Collection<VoiceSession>;
    /** VoiceStats */
    voiceStatsCollection: Collection<VoiceStat>;
    /** VotingProposals */
    votingProposalsCollection: Collection<VotingProposalDoc>;
    /** WantedList */
    wantedListCollection: Collection<WantedDoc>;
    /** WelfareClaims */
    welfareClaimsCollection: Collection<Document>;
    /** WorkProfiles */
    workProfilesCollection: Collection<WorkProfileDoc>;
    /** WorldEventAnnouncements */
    worldEventAnnouncementsCollection: Collection<WorldEventAnnouncement>;
    /** WorldEventContributions */
    worldEventContributionsCollection: Collection<WorldEventContribution>;
    /** WorldEvents */
    worldEventsCollection: Collection<WorldEventDoc>;

    /** 語音 XP session 表，第一次使用時才建立 */
    voiceXpSessions?: Map<string, VoiceXpSession>;
  }
}

export {};
