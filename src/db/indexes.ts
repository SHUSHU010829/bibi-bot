import { Collection, Db } from "mongodb";
import { errMessage } from "../utils/errorInfo";
import type { DbCollections } from "./collections";
import logger = require("../utils/logger");

// 索引之間夾著幾段 idempotent 的一次性資料修補，順序與拆分前一致，不要重排：
// 部分修補要先於它依賴的唯一索引建立，否則重複資料會讓建索引失敗。
export async function ensureIndexes(database: Db, collections: DbCollections) {
  const {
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
    guildShopPurchasesCollection, feastsCollection, feastSlotsCollection,
    caravansCollection,
    expeditionsCollection,
    marketListingsCollection, barterListingsCollection, marketplaceMailboxCollection,
    marketSalesCollection, cooldownRemindersCollection, notifySettingsCollection,
    oreMarketPricesCollection, eventAnnouncementsCollection, donationSessionsCollection,
    donationRecordsCollection, unmatchedDonationsCollection, dashboardAuditLogCollection,
    cronJobLogCollection, userSettingsCollection, commandStatsCollection,
    guildSettingsCollection, supportKeysCollection, supportReportsCollection, supportTakeoversCollection,
    surveyResponsesCollection, gameRoomsCollection, countersCollection,
    rssWeeklyPostsCollection, countdownsCollection, remindersCollection,
    reminderJobsCollection,
  } = collections;

  await kobo99WeeksCollection
    .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "kobo99_week_ttl" })
    .catch((e) => logger.warn(`Kobo99Weeks 索引建立失敗：${e.message}`));
  await readmoo99WeeksCollection
    .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "readmoo99_week_ttl" })
    .catch((e) => logger.warn(`Readmoo99Weeks 索引建立失敗：${e.message}`));

  // 提醒事項索引：tick 每分鐘掃 fireAt 已到的任務；完成 / 延後 / 退出依 (提醒, 使用者, 第幾次) 刪任務
  await reminderJobsCollection
    .createIndex({ fireAt: 1 }, { name: "reminder_job_fire" })
    .catch((e) => logger.warn(`ReminderJobs 索引建立失敗：${e.message}`));
  await reminderJobsCollection
    .createIndex(
      { reminderId: 1, userId: 1, occurrenceAt: 1 },
      { name: "reminder_job_owner" },
    )
    .catch(() => {});
  await remindersCollection
    .createIndex(
      { "participants.userId": 1, finished: 1, dueAt: 1 },
      { name: "reminder_participant_active" },
    )
    .catch((e) => logger.warn(`Reminders 索引建立失敗：${e.message}`));
  await remindersCollection
    .createIndex({ kind: 1, ownerId: 1, finished: 1 }, { name: "reminder_owner_active" })
    .catch(() => {});
  await remindersCollection
    .createIndex({ kind: 1, guildId: 1, finished: 1 }, { name: "reminder_guild_active" })
    .catch(() => {});
  // 結束後保留 keepAfterDays 天（讓追加提醒 / 舊私訊按鈕還能查到），之後 TTL 清掉
  {
    const keepDays = require("../config").reminder?.keepAfterDays ?? 7;
    const keepSec = Math.max(1, Math.round(keepDays * 86400));
    await remindersCollection
      .createIndex({ finishedAt: 1 }, { expireAfterSeconds: keepSec, name: "reminder_finished_ttl" })
      .catch(async (e) => {
        await database
          .command({
            collMod: "Reminders",
            index: { name: "reminder_finished_ttl", expireAfterSeconds: keepSec },
          })
          .catch(() => logger.warn(`Reminders TTL 索引建立失敗：${e.message}`));
      });
  }

  // 日期倒數提醒索引：cron 每天掃「未結束、依到期時間排序」
  await countdownsCollection
    .createIndex(
      { finished: 1, targetAt: 1 },
      { name: "countdown_active_target" },
    )
    .catch((e) =>
      logger.warn(`Countdowns 索引建立失敗：${e.message}`),
    );
  await countdownsCollection
    .createIndex({ guildId: 1, createdAt: -1 }, { name: "countdown_guild_recent" })
    .catch(() => {});
  // 期間提醒：每分鐘掃「未結束且 nextAt 已到」的 doc
  await countdownsCollection
    .createIndex(
      { mode: 1, finished: 1, nextAt: 1 },
      { name: "countdown_interval_next" },
    )
    .catch((e) =>
      logger.warn(`Countdowns 期間提醒索引建立失敗：${e.message}`),
    );
  await serverFlagsCollection
    .createIndex({ guildId: 1, key: 1 }, { unique: true, name: "server_flag_unique" })
    .catch((e) =>
      logger.warn(`ServerFlags 索引建立失敗：${e.message}`),
    );
  // 到期後保留 keepAfterDays 天再由 TTL 自動清掉。只有已結束（有 finishedAt）
  // 的 doc 會被掃到，進行中的（無此欄位）不受影響。改設定值後用 collMod 更新秒數。
  {
    const keepDays = require("../config").countdown?.keepAfterDays ?? 3;
    const keepSec = Math.max(1, Math.round(keepDays * 86400));
    await countdownsCollection
      .createIndex(
        { finishedAt: 1 },
        { expireAfterSeconds: keepSec, name: "countdown_finished_ttl" },
      )
      .catch(async (e) => {
        await database
          .command({
            collMod: "Countdowns",
            index: { name: "countdown_finished_ttl", expireAfterSeconds: keepSec },
          })
          .catch(() =>
            logger.warn(`Countdowns TTL 索引建立失敗：${e.message}`),
          );
      });
  }

  // 抖內系統索引
  // - code unique：用於 webhook 對應 session
  // - status + createdAt：給 reconcile cron 掃過期 pending
  // - createdAt TTL 24 小時：sessionTtlMinutes 是 30 分業務語意，
  //   存 24 小時是保留一段時間讓對帳查得到，避免 mongo TTL 把剛 grant
  //   完還沒寫 record 的 doc 掃掉
  await donationSessionsCollection
    .createIndex({ code: 1 }, { unique: true, name: "uniq_donation_session_code" })
    .catch((e) =>
      logger.warn(`DonationSessions code 索引建立失敗：${e.message}`),
    );
  // sessionId index：website /api/donation/status/[id] 用這個查
  await donationSessionsCollection
    .createIndex({ sessionId: 1 }, { unique: true, name: "uniq_donation_session_id" })
    .catch((e) =>
      logger.warn(`DonationSessions sessionId 索引建立失敗：${e.message}`),
    );
  // donation_records.sessionId 同樣讓 website 反查 perks
  await donationRecordsCollection
    .createIndex({ sessionId: 1 }, { name: "donation_record_sessionId", sparse: true })
    .catch((e) =>
      logger.warn(`DonationRecords sessionId 索引建立失敗：${e.message}`),
    );
  await donationSessionsCollection
    .createIndex({ status: 1, createdAt: 1 }, { name: "donation_session_status_time" })
    .catch((e) =>
      logger.warn(`DonationSessions status 索引建立失敗：${e.message}`),
    );
  await donationSessionsCollection
    .createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 24 * 60 * 60, name: "donation_session_ttl_24h" },
    )
    .catch((e) =>
      logger.warn(`DonationSessions TTL 索引建立失敗：${e.message}`),
    );

  // donation_records：tradeNo unique 為冪等鍵；歷史永久保留不設 TTL
  await donationRecordsCollection
    .createIndex({ tradeNo: 1 }, { unique: true, name: "uniq_donation_record_trade" })
    .catch((e) =>
      logger.warn(`DonationRecords tradeNo 索引建立失敗：${e.message}`),
    );
  await donationRecordsCollection
    .createIndex(
      { userId: 1, guildId: 1, grantedAt: -1 },
      { name: "donation_record_user_guild_time" },
    )
    .catch((e) =>
      logger.warn(`DonationRecords 玩家索引建立失敗：${e.message}`),
    );
  await donationRecordsCollection
    .createIndex(
      { guildId: 1, grantedAt: -1 },
      { name: "donation_record_guild_time" },
    )
    .catch((e) =>
      logger.warn(`DonationRecords guild 索引建立失敗：${e.message}`),
    );

  // unmatched_donations：code 找不到 session 時的備援。tradeNo 仍然 unique
  // 防止 webhook 重送重複寫入。resolved=false 是待處理。
  await unmatchedDonationsCollection
    .createIndex(
      { tradeNo: 1 },
      { unique: true, name: "uniq_unmatched_trade" },
    )
    .catch((e) =>
      logger.warn(`UnmatchedDonations tradeNo 索引建立失敗：${e.message}`),
    );
  await unmatchedDonationsCollection
    .createIndex(
      { resolved: 1, createdAt: -1 },
      { name: "unmatched_resolved_time" },
    )
    .catch((e) =>
      logger.warn(`UnmatchedDonations resolved 索引建立失敗：${e.message}`),
    );

  // Dashboard 稽核日誌索引：依 admin / action 篩、90 天 TTL 自動清。
  // 純依時間倒序查由 TTL 的 { ts: 1 } 反向掃描即可，不另建 { ts: -1 }。
  await dashboardAuditLogCollection
    .createIndex({ adminId: 1, ts: -1 }, { name: "audit_admin_time" })
    .catch((e) =>
      logger.warn(`DashboardAuditLog admin 索引建立失敗：${e.message}`),
    );
  await dashboardAuditLogCollection
    .createIndex({ action: 1, ts: -1 }, { name: "audit_action_time" })
    .catch((e) =>
      logger.warn(`DashboardAuditLog action 索引建立失敗：${e.message}`),
    );
  await dashboardAuditLogCollection
    .createIndex(
      { ts: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "audit_ttl_90d" },
    )
    .catch((e) =>
      logger.warn(`DashboardAuditLog TTL 索引建立失敗：${e.message}`),
    );

  // Cron 任務紀錄索引：依任務名 + 時間倒序查（唯一讀取路徑）、30 天 TTL 自動清。
  // 不建純 { startedAt: -1 }：沒有不帶 name 的查詢會用到它，且 TTL 的
  // { startedAt: 1 } 也能反向掃描。
  await cronJobLogCollection
    .createIndex({ name: 1, startedAt: -1 }, { name: "cron_log_name_time" })
    .catch((e) =>
      logger.warn(`CronJobLog name 索引建立失敗：${e.message}`),
    );
  await cronJobLogCollection
    .createIndex(
      { startedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "cron_log_ttl_30d" },
    )
    .catch((e) =>
      logger.warn(`CronJobLog TTL 索引建立失敗：${e.message}`),
    );

  // UserSettings：(userId, guildId) 唯一
  await supportKeysCollection
    .createIndex({ guildId: 1 }, { unique: true, name: "support_key_guild" })
    .catch((e: unknown) => logger.warn(`SupportKeys 索引建立失敗：${errMessage(e)}`));
  await supportTakeoversCollection
    .createIndexes([
      { key: { channelId: 1 }, unique: true, name: "support_takeover_channel" },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: "support_takeover_ttl" },
    ])
    .catch((e: unknown) => logger.warn(`SupportTakeovers 索引建立失敗：${errMessage(e)}`));
  await supportReportsCollection
    .createIndexes([
      { key: { guildId: 1, status: 1, createdAt: 1 }, name: "support_report_status" },
      { key: { "tickets.channelId": 1 }, name: "support_report_ticket" },
      // 只有結案的回報有 expiresAt，還沒決定的不會被清掉
      { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: "support_report_ttl" },
    ])
    .catch((e: unknown) => logger.warn(`SupportReports 索引建立失敗：${errMessage(e)}`));

  await guildSettingsCollection
    .createIndex({ guildId: 1 }, { unique: true, name: "uniq_guild_settings" })
    .catch((e) =>
      logger.warn(`GuildSettings 唯一索引建立失敗：${e.message}`),
    );
  await userSettingsCollection
    .createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_user_settings" },
    )
    .catch((e) =>
      logger.warn(`UserSettings 唯一索引建立失敗：${e.message}`),
    );

  // CommandStats：name 唯一（一個指令一筆）；排行查詢靠 count 索引
  await commandStatsCollection
    .createIndex({ name: 1 }, { unique: true, name: "uniq_command_stats_name" })
    .catch((e) =>
      logger.warn(`CommandStats name 索引建立失敗：${e.message}`),
    );
  await commandStatsCollection
    .createIndex({ count: -1 }, { name: "command_stats_count_desc" })
    .catch((e) =>
      logger.warn(`CommandStats count 索引建立失敗：${e.message}`),
    );

  // SurveyResponses：(userId, guildId) 唯一；統計查詢靠 (guildId, completedAt)
  await surveyResponsesCollection
    .createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_survey_user_guild" },
    )
    .catch((e) =>
      logger.warn(`SurveyResponses 唯一索引建立失敗：${e.message}`),
    );
  await surveyResponsesCollection
    .createIndex(
      { guildId: 1, completedAt: -1 },
      { name: "survey_guild_completed" },
    )
    .catch((e) =>
      logger.warn(`SurveyResponses 統計索引建立失敗：${e.message}`),
    );

  await economySnapshotsCollection
    .createIndex({ guildId: 1, date: 1 }, { unique: true })
    .catch((e) =>
      logger.warn(`EconomySnapshots index 建立失敗：${e.message}`),
    );

  // 銀行系統索引
  await coinDepositsCollection
    .createIndex({ userId: 1, guildId: 1, status: 1 }, { name: "coin_deposit_user_status" })
    .catch((e) => logger.warn(`CoinDeposits index 建立失敗：${e.message}`));
  await coinDepositsCollection
    .createIndex({ depositId: 1 }, { unique: true, name: "uniq_coin_deposit_id" })
    .catch((e) => logger.warn(`CoinDeposits depositId index 建立失敗：${e.message}`));
  await creditProfilesCollection
    .createIndex({ userId: 1, guildId: 1 }, { unique: true, name: "uniq_credit_user_guild" })
    .catch((e) => logger.warn(`CreditProfiles index 建立失敗：${e.message}`));
  await goldHoldingsCollection
    .createIndex({ userId: 1, guildId: 1 }, { unique: true, name: "uniq_gold_holding_user_guild" })
    .catch((e) => logger.warn(`GoldHoldings index 建立失敗：${e.message}`));
  await goldDepositsCollection
    .createIndex({ depositId: 1 }, { unique: true, name: "uniq_gold_deposit_id" })
    .catch((e) => logger.warn(`GoldDeposits index 建立失敗：${e.message}`));
  await goldDepositsCollection
    .createIndex({ userId: 1, guildId: 1, status: 1 }, { name: "gold_deposit_user_status" })
    .catch((e) => logger.warn(`GoldDeposits user index 建立失敗：${e.message}`));
  await savingsAccountsCollection
    .createIndex({ userId: 1, guildId: 1 }, { unique: true, name: "uniq_savings_user_guild" })
    .catch((e) => logger.warn(`SavingsAccounts index 建立失敗：${e.message}`));
  await loansCollection
    .createIndex({ loanId: 1 }, { unique: true, name: "uniq_loan_id" })
    .catch((e) => logger.warn(`Loans index 建立失敗：${e.message}`));
  await loansCollection
    .createIndex({ userId: 1, guildId: 1, status: 1 }, { name: "loan_user_status" })
    .catch((e) => logger.warn(`Loans user index 建立失敗：${e.message}`));
  await loansCollection
    .createIndex({ status: 1, dueAt: 1 }, { name: "loan_status_due" })
    .catch((e) => logger.warn(`Loans due index 建立失敗：${e.message}`));
  await creditFlagsCollection
    .createIndex({ flagId: 1 }, { unique: true, name: "uniq_credit_flag_id" })
    .catch((e) => logger.warn(`CreditFlags index 建立失敗：${e.message}`));
  await creditFlagsCollection
    .createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60, name: "credit_flag_ttl_90d" })
    .catch((e) => logger.warn(`CreditFlags TTL 索引建立失敗：${e.message}`));
  // 礦石市價：date unique 作冪等鍵（freeze 當日只寫一次），走勢查詢靠 date 排序
  await oreMarketPricesCollection
    .createIndex({ date: 1 }, { unique: true, name: "uniq_ore_market_date" })
    .catch((e) =>
      logger.warn(`OreMarketPrices index 建立失敗：${e.message}`),
    );
  // 限時活動公告去重：同活動同階段同實例只發一次；createdAt TTL 400 天清理
  await eventAnnouncementsCollection
    .createIndex(
      { eventId: 1, phase: 1, occurrence: 1 },
      { unique: true, name: "uniq_event_announce" },
    )
    .catch((e) =>
      logger.warn(`EventAnnouncements index 建立失敗：${e.message}`),
    );

  // 周表 RSS 已貼文記錄：同 feed × 同貼文 × 同 thread 唯一（跨週貼兩個 thread 各記一筆）
  await rssWeeklyPostsCollection
    .createIndex(
      { feedId: 1, itemKey: 1, threadId: 1 },
      { unique: true, name: "uniq_weekly_post_thread" },
    )
    .catch((e) =>
      logger.warn(`RssWeeklyPosts uniq index 建立失敗：${e.message}`),
    );
  await rssWeeklyPostsCollection
    .createIndex({ weekStart: 1 }, { name: "weekly_post_weekStart" })
    .catch((e) =>
      logger.warn(`RssWeeklyPosts weekStart index 建立失敗：${e.message}`),
    );
  await eventAnnouncementsCollection
    .createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 400 * 24 * 60 * 60, name: "event_announce_ttl_400d" },
    )
    .catch((e) =>
      logger.warn(`EventAnnouncements TTL 索引建立失敗：${e.message}`),
    );
  await cooldownRemindersCollection
    .createIndex({ userId: 1, guildId: 1, type: 1 }, { unique: true })
    .catch((e) =>
      logger.warn(`CooldownReminders index 建立失敗：${e.message}`),
    );
  await cooldownRemindersCollection
    .createIndex({ enabled: 1, notified: 1, readyAt: 1 })
    .catch((e) =>
      logger.warn(`CooldownReminders 掃描索引建立失敗：${e.message}`),
    );
  await notifySettingsCollection
    .createIndex({ userId: 1, guildId: 1 }, { unique: true })
    .catch((e) =>
      logger.warn(`NotifySettings index 建立失敗：${e.message}`),
    );

  // === 資料庫瘦身：補上遺漏的 TTL，讓「用完即丟」的資料自動過期 ===
  // 設計原則：TTL 錨在「終態專屬」的 Date 欄位（settledAt / closedAt / ended_at…），
  // 進行中的 doc 因缺該欄位天然被排除，不需 partial index。保留天數走 config.dbMaintenance。
  // 型別限制：Mongo TTL 只認 BSON Date；數字時間欄（如 BossEvents.settled_at）改用 cron 清。
  {
    const { dbMaintenance: dbm } = require("../config");
    const days = (n: number) => Math.max(1, Math.round(n * 86400));
    const ttl = async (
      col: Collection<any>,
      key: string,
      retDays: number,
      name: string,
      extra: Record<string, unknown> = {},
    ) => {
      await col
        .createIndex(
          { [key]: 1 },
          { expireAfterSeconds: days(retDays), name, ...extra },
        )
        .catch((e: Error) =>
          logger.warn(`TTL 索引 ${name} 建立失敗：${e.message}`),
        );
    };

    // 去重記錄：純冪等，過期無影響
    await ttl(twitchScoreFlushesCollection, "flushedAt", dbm.twitchFlushRetentionDays, "twitch_flush_ttl");
    await ttl(rssWeeklyPostsCollection, "postedAt", dbm.rssWeeklyPostRetentionDays, "rss_weekly_post_ttl");

    // 股市事件日誌：只讀近 4 小時 + 當天，舊事件不再讀
    await ttl(stockEventsCollection, "timestamp", dbm.stockEventRetentionDays, "stock_events_ttl");

    // 結束的對局 / 活動：錨在終態欄位（sparse，進行中的 doc 不受影響）
    await ttl(quizGamesCollection, "settledAt", dbm.quizRetentionDays, "quiz_settled_ttl", { sparse: true });
    await ttl(quizGamesCollection, "cancelledAt", dbm.quizRetentionDays, "quiz_cancelled_ttl", { sparse: true });
    await ttl(hostedEventsCollection, "settledAt", dbm.hostedEventRetentionDays, "hosted_settled_ttl", { sparse: true });
    await ttl(hostedEventsCollection, "cancelledAt", dbm.hostedEventRetentionDays, "hosted_cancelled_ttl", { sparse: true });
    await ttl(hostedEventsCollection, "rejectedAt", dbm.hostedEventRetentionDays, "hosted_rejected_ttl", { sparse: true });
    // 贊助明細要活得比活動久一點（退款查核用），用募資保留天數的兩倍
    await ttl(eventFundDonationsCollection, "createdAt", dbm.hostedEventRetentionDays * 2, "fund_donation_ttl");
    await ttl(votingProposalsCollection, "finalizedAt", dbm.votingRetentionDays, "voting_finalized_ttl", { sparse: true });
    await ttl(votingProposalsCollection, "cancelledAt", dbm.votingRetentionDays, "voting_cancelled_ttl", { sparse: true });
    await ttl(gameRoomsCollection, "closedAt", dbm.gameRoomRetentionDays, "gameroom_closed_ttl", { sparse: true });

    // 世界事件：終態後仍需 ≥ 冷卻期（同類 7 天）供 isOnCooldown 查詢，保留 14 天含 buffer
    await ttl(worldEventsCollection, "ended_at", dbm.worldEventEndedRetentionDays, "world_event_ended_ttl", { sparse: true });

    // 公會週任務領取：防重複領取只在當週有效，過期週期可清
    await ttl(guildClubQuestClaimsCollection, "claimedAt", dbm.guildQuestClaimRetentionDays, "gcqc_claimed_ttl");

    // 魔王個人戰績：血量預估只讀近 10 場，保留半年給 /魔王 戰績 與 /bossstats 回顧
    await ttl(bossPlayerStatsCollection, "settledAt", dbm.bossPlayerStatsRetentionDays, "boss_player_stats_ttl");

    // 每日經濟快照：通膨趨勢，讀取只用近 30 天，保留一年綽綽有餘
    await ttl(economySnapshotsCollection, "takenAt", dbm.economySnapshotRetentionDays, "economy_snapshot_ttl", { sparse: true });

    // 統計三表：只進不出的成長主因；加 TTL 後 /統計「全部」= 近 statsRetentionDays 天
    await ttl(messageStatsCollection, "lastMessageAt", dbm.statsRetentionDays, "message_stats_ttl", { sparse: true });
    await ttl(voiceStatsCollection, "leftAt", dbm.statsRetentionDays, "voice_stats_ttl", { sparse: true });
    await ttl(channelActivityCollection, "lastActivityAt", dbm.statsRetentionDays, "channel_activity_ttl", { sparse: true });
  }

  // 移除孤兒 collection：CoinTransfers 是舊版每日轉帳額度的殘留，
  // 現行額度改由 CoinTransactions 即時聚合（見 transferService），全 codebase 已無讀寫。
  await database
    .dropCollection("CoinTransfers")
    .then(() => logger.info(`[DATA] 已移除孤兒 collection：CoinTransfers`))
    .catch(() => {});

  // 移除冗餘索引：讓既有部署也真的把不再建立的索引清掉，回收儲存 + 少一份寫入放大。
  // - inv_user_guild：是 inv_user_guild_item 的前綴，查整包背包走複合索引即可。
  // - audit_ts_desc / cron_log_time_desc：單欄反向索引，對應的 TTL 升冪索引反向掃描即可，
  //   且 cron 只有帶 name 的查詢（走 cron_log_name_time）。
  // 只呼叫 dropIndex，文件型別無關，所以收成 Collection<any>
  const redundantIndexes: [Collection<any>, string][] = [
    [userInventoryCollection, "inv_user_guild"],
    [dashboardAuditLogCollection, "audit_ts_desc"],
    [cronJobLogCollection, "cron_log_time_desc"],
  ];
  for (const [coll, idx] of redundantIndexes) {
    await coll
      .dropIndex(idx)
      .then(() => logger.info(`[DATA] 已移除冗餘索引：${idx}`))
      .catch(() => {});
  }

  logger.info(`[DATA] Successfully connected to MongoDB!`);

  // 自動修補沒有 category / drawCount 的舊資料（idempotent，沒事就不動）
  try {
    const missingCategory = await collection.updateMany(
      // 舊資料可能根本沒有 category 欄位，也可能存成 null
      { $or: [{ category: { $exists: false } }, { category: null as unknown as undefined }] },
      { $set: { category: "lunch" } }
    );
    const missingDrawCount = await collection.updateMany(
      { drawCount: { $exists: false } },
      { $set: { drawCount: 0 } }
    );
    if (missingCategory.modifiedCount > 0 || missingDrawCount.modifiedCount > 0) {
      logger.info(
        `[DATA] 自動修補舊資料：補 category ${missingCategory.modifiedCount} 筆（預設 lunch）、補 drawCount ${missingDrawCount.modifiedCount} 筆`);
    }
  } catch (migrateError) {
    logger.warn(
      `修補舊資料失敗：${errMessage(migrateError)}`);
  }

  // 建立 FoodList 索引（防止同名同類別重複，加速排行榜排序）
  try {
    await collection.createIndex(
      { name: 1, category: 1, beverageStore: 1 },
      { unique: true, name: "uniq_food_identity" }
    );
    await collection.createIndex(
      { drawCount: -1 },
      { name: "drawCount_desc" }
    );
  } catch (indexError) {
    logger.warn(
      `Failed to create FoodList index (可能有重複資料需要先清理):\n${errMessage(indexError)}`);
  }

  // 等級系統索引
  try {
    await userLevelsCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_user_guild" }
    );
    await userLevelsCollection.createIndex(
      { guildId: 1, totalXp: -1 },
      { name: "guild_xp_desc" }
    );
    await userLevelsCollection.createIndex(
      { guildId: 1, level: -1, totalXp: -1 },
      { name: "guild_level_desc" }
    );

    await levelTransactionsCollection.createIndex(
      { userId: 1, guildId: 1, createdAt: -1 },
      { name: "user_guild_time" }
    );
    await levelTransactionsCollection.createIndex(
      { guildId: 1, date: 1 },
      { name: "guild_date" }
    );
    await levelTransactionsCollection.createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "level_tx_ttl_30d" }
    );

    await dailyCheckinCollection.createIndex(
      { userId: 1, guildId: 1, date: 1 },
      { unique: true, name: "uniq_user_guild_date" }
    );
    await dailyCheckinCollection.createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "ttl_90d" }
    );

    await levelRolesCollection.createIndex(
      { guildId: 1, level: 1 },
      { unique: true, name: "uniq_guild_level" }
    );

    await voiceSessionsCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_voice_user_guild" }
    );

    await twitchScoreFlushesCollection.createIndex(
      { sessionId: 1 },
      { unique: true, name: "uniq_twitch_session" }
    );

    // 金幣系統索引
    await userCoinsCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_coin_user_guild" }
    );

    await coinTransactionsCollection.createIndex(
      { userId: 1, guildId: 1, createdAt: -1 },
      { name: "coin_user_guild_time" }
    );
    await coinTransactionsCollection.createIndex(
      { userId: 1, guildId: 1, source: 1, date: 1 },
      { name: "coin_user_guild_source_date" }
    );
    await coinTransactionsCollection.createIndex(
      { guildId: 1, date: 1 },
      { name: "coin_guild_date" }
    );
    await coinTransactionsCollection.createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "coin_ttl_30d" }
    );

    // 待收轉帳 / 贈送索引
    await pendingTransfersCollection.createIndex(
      { offer_id: 1 },
      { unique: true, name: "uniq_pending_transfer_id" }
    );
    // 到期掃描：撈 pending 且已過期
    await pendingTransfersCollection.createIndex(
      { status: 1, expires_at: 1 },
      { name: "pending_transfer_status_expiry" }
    );
    // 每人待處理數量上限查詢（寄件方）
    await pendingTransfersCollection.createIndex(
      { guild_id: 1, sender_id: 1, status: 1 },
      { name: "pending_transfer_sender_status" }
    );
    // 收到 / 拒收後歷史保留 30 天再清（pending 一律 <24h，不會被提早清掉）
    await pendingTransfersCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "pending_transfer_ttl_30d" }
    );

    // 21 點對局索引：每位玩家同 guild 同時只能有一局 playing，靠 status 過濾不上 unique
    await blackjackGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_bj_gameId" }
    );
    await blackjackGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "bj_user_guild_status" }
    );
    // 用 cron 自己掃 abandoned 局退錢 → 結算後 30 天再清，避免 TTL 提前刪掉還沒退款的 doc
    await blackjackGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "bj_ttl_30d" }
    );

    // HI-LO 對局索引：邏輯與 21 點相同，每位玩家同 guild 同時只能有一局 playing
    await hiloGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_hl_gameId" }
    );
    await hiloGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "hl_user_guild_status" }
    );
    await hiloGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "hl_ttl_30d" }
    );

    // 爬塔對局索引：每位玩家同 guild 同時只能有一局 playing
    await towerGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_tw_gameId" }
    );
    await towerGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "tw_user_guild_status" }
    );
    await towerGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "tw_ttl_30d" }
    );

    // 踩地雷對局索引：每位玩家同 guild 同時只能有一局 playing
    await minesGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_mn_gameId" }
    );
    await minesGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "mn_user_guild_status" }
    );
    await minesGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "mn_ttl_30d" }
    );

    // 刮刮樂對局索引：每位玩家同 guild 同時只能有一張 playing
    await scratchGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_sc_gameId" }
    );
    await scratchGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "sc_user_guild_status" }
    );
    await scratchGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "sc_ttl_30d" }
    );

    // 尋寶（Keno）對局索引：每位玩家同 guild 同時只能有一局 selecting
    await kenoGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_keno_gameId" }
    );
    await kenoGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "keno_user_guild_status" }
    );
    await kenoGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "keno_ttl_30d" }
    );

    // 火箭對局索引：邏輯與 hilo 相同，同 guild 同人同時只能有一局 playing
    await crashGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_crash_gameId" }
    );
    await crashGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "crash_user_guild_status" }
    );
    await crashGamesCollection.createIndex(
      { status: 1, bustAt: 1 },
      { name: "crash_status_bust" }
    );
    await crashGamesCollection.createIndex(
      { userId: 1, guildId: 1, createdAt: -1 },
      { name: "crash_user_guild_time" }
    );
    await crashGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "crash_ttl_30d" }
    );

    // 射龍門對局索引：每位玩家同 guild 同時只能有一局 playing
    await dragonGateGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_dg_gameId" }
    );
    await dragonGateGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "dg_user_guild_status" }
    );
    await dragonGateGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "dg_ttl_30d" }
    );

    // 輪盤對局索引：邏輯與 21 點相同，每位玩家同 guild 同時只能有一局 betting
    await rouletteGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_roulette_gameId" }
    );
    await rouletteGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "roulette_user_guild_status" }
    );
    await rouletteGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "roulette_ttl_30d" }
    );

    // 德州撲克牌桌索引：channel-scoped，同頻道同時只能有一桌等候/進行
    await pokerGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_poker_gameId" }
    );
    await pokerGamesCollection.createIndex(
      { channelId: 1, status: 1 },
      { name: "poker_channel_status" }
    );
    await pokerGamesCollection.createIndex(
      { "players.userId": 1, status: 1 },
      { name: "poker_player_status" }
    );
    await pokerGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "poker_ttl_30d" }
    );

    // 賽馬牌桌索引：channel-scoped 售票期 + cron 撈逾期局開賽
    await horseRaceGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_hr_gameId" }
    );
    await horseRaceGamesCollection.createIndex(
      { channelId: 1, status: 1 },
      { name: "hr_channel_status" }
    );
    await horseRaceGamesCollection.createIndex(
      { status: 1, expiresAt: 1 },
      { name: "hr_status_expiry" }
    );
    await horseRaceGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "hr_ttl_30d" }
    );

    // 單人德州撲克索引：每人同 guild 同時只能有一局 playing
    await casinoHoldemGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_ch_gameId" }
    );
    await casinoHoldemGamesCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "ch_user_guild_status" }
    );
    await casinoHoldemGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "ch_ttl_30d" }
    );

    // 搶紅包索引：channel-scoped + 到期掃描
    await redPacketGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_rp_gameId" }
    );
    await redPacketGamesCollection.createIndex(
      { status: 1, expiresAt: 1 },
      { name: "rp_status_expiry" }
    );
    await redPacketGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "rp_ttl_30d" }
    );

    // 俄羅斯輪盤索引：channel-scoped 等候 + 到期掃描
    await russianRouletteGamesCollection.createIndex(
      { gameId: 1 },
      { unique: true, name: "uniq_rr_gameId" }
    );
    await russianRouletteGamesCollection.createIndex(
      { channelId: 1, status: 1 },
      { name: "rr_channel_status" }
    );
    await russianRouletteGamesCollection.createIndex(
      { status: 1, expiresAt: 1 },
      { name: "rr_status_expiry" }
    );
    await russianRouletteGamesCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "rr_ttl_30d" }
    );

    // 賓果大廳場次索引：同時只能有一場 open（partial unique）+ 到期掃描
    await bingoHallRoundsCollection.createIndex(
      { roundId: 1 },
      { unique: true, name: "uniq_bh_roundId" }
    );
    await bingoHallRoundsCollection.createIndex(
      { status: 1 },
      {
        unique: true,
        partialFilterExpression: { status: "open" },
        name: "uniq_bh_single_open",
      }
    );
    await bingoHallRoundsCollection.createIndex(
      { status: 1, scheduledAt: 1 },
      { name: "bh_status_scheduled" }
    );
    await bingoHallRoundsCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "bh_ttl_90d" }
    );

    // 賓果大廳卡片索引
    await bingoHallCardsCollection.createIndex(
      { cardId: 1 },
      { unique: true, name: "uniq_bhc_cardId" }
    );
    await bingoHallCardsCollection.createIndex(
      { roundId: 1, userId: 1 },
      { name: "bhc_round_user" }
    );
    await bingoHallCardsCollection.createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "bhc_ttl_90d" }
    );

    // 賭場「再來一局」：每人每款遊戲一筆，舊紀錄 30 天後清掉
    await casinoLastBetsCollection.createIndex(
      { userId: 1, guildId: 1, game: 1 },
      { unique: true, name: "uniq_lastbet_user_guild_game" }
    );
    await casinoLastBetsCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "lastbet_ttl_30d" }
    );

    // 商店：背包索引（同人同 guild 同 itemId 可有多筆，因為到期時間/裝備狀態不同）
    // 只建 (userId, guildId, itemId)；(userId, guildId) 是它的前綴，查整包背包
    // 同樣走這條，不另建避免重複寫入放大。
    await userInventoryCollection.createIndex(
      { userId: 1, guildId: 1, itemId: 1 },
      { name: "inv_user_guild_item" }
    );
    await userInventoryCollection.createIndex(
      { guildId: 1, expiresAt: 1 },
      { name: "inv_guild_expiry" }
    );

    // 商店：交易紀錄
    await shopTransactionsCollection.createIndex(
      { userId: 1, guildId: 1, createdAt: -1 },
      { name: "shop_tx_user_guild_time" }
    );
    await shopTransactionsCollection.createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 180 * 24 * 60 * 60, name: "shop_tx_ttl_180d" }
    );

    // 商店：身份組快取（每 guild 每色一筆，避免重複建立）
    await shopRoleCacheCollection.createIndex(
      { guildId: 1, hex: 1 },
      { unique: true, name: "uniq_role_cache_guild_hex" }
    );

    // 樂透系統索引(歷史是核心資產,不設 TTL)
    await lotteryDrawsCollection.createIndex(
      { drawId: 1 },
      { unique: true, name: "uniq_lottery_drawId" }
    );
    await lotteryDrawsCollection.createIndex(
      { lotteryType: 1, status: 1 },
      { name: "lottery_type_status" }
    );
    await lotteryDrawsCollection.createIndex(
      { "scheduledReminders.fireAt": 1, "scheduledReminders.fired": 1 },
      { name: "lottery_reminders" }
    );

    await lotteryTicketsCollection.createIndex(
      { drawId: 1, matched: -1 },
      { name: "lottery_tickets_draw_matched" }
    );
    await lotteryTicketsCollection.createIndex(
      { userId: 1, guildId: 1, createdAt: -1 },
      { name: "lottery_tickets_user" }
    );
    // 買票時「同期同人同號碼就合併」的查找鍵，兼供 /彩券 資訊、網站 dashboard 算個人持票數
    await lotteryTicketsCollection.createIndex(
      { drawId: 1, userId: 1, comboKey: 1 },
      { name: "lottery_tickets_draw_user_combo" }
    );
    // 遊戲稱號「中過頭獎」在每次 bet / payout 都會查一次；沒有這個索引就會掃完該玩家所有票券
    await lotteryTicketsCollection.createIndex(
      { userId: 1, guildId: 1, matched: -1 },
      { name: "lottery_tickets_user_matched" }
    );
    await lotteryTicketsCollection.createIndex(
      { subscriptionId: 1 },
      { name: "lottery_tickets_subscription" }
    );
    await lotteryTicketsCollection.createIndex(
      { wheelingId: 1 },
      { name: "lottery_tickets_wheel" }
    );
    await lotteryTicketsCollection.createIndex(
      { ticketId: 1 },
      { unique: true, name: "uniq_lottery_ticketId" }
    );

    await lotterySubscriptionsCollection.createIndex(
      { status: 1, nextDrawId: 1 },
      { name: "lottery_subs_status_next" }
    );
    await lotterySubscriptionsCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      { name: "lottery_subs_user_status" }
    );
    await lotterySubscriptionsCollection.createIndex(
      { subscriptionId: 1 },
      { unique: true, name: "uniq_lottery_subscriptionId" }
    );

    await lotteryWheelsCollection.createIndex(
      { userId: 1, guildId: 1, createdAt: -1 },
      { name: "lottery_wheels_user" }
    );
    await lotteryWheelsCollection.createIndex(
      { wheelingId: 1 },
      { unique: true, name: "uniq_lottery_wheelingId" }
    );

    // 救濟金領取紀錄
    await welfareClaimsCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_welfare_user_guild" }
    );

    // 任務進度：(user, guild, quest, period) 唯一
    await questProgressCollection.createIndex(
      { userId: 1, guildId: 1, questId: 1, period: 1 },
      { unique: true, name: "uniq_quest_user_guild_quest_period" }
    );
    await questProgressCollection.createIndex(
      { guildId: 1, period: 1, questId: 1 },
      { name: "quest_guild_period_quest" }
    );
    await questProgressCollection.createIndex(
      { updatedAt: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "quest_ttl_90d" }
    );

    // 任務通知偏好：(user, guild) 唯一
    await questSettingsCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_quest_settings_user_guild" }
    );

    // 任務指派：(user, guild, tier, period) 唯一
    await questAssignmentsCollection.createIndex(
      { userId: 1, guildId: 1, tier: 1, period: 1 },
      { unique: true, name: "uniq_quest_assign_user_guild_tier_period" }
    );
    await questAssignmentsCollection.createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 60 * 24 * 60 * 60, name: "quest_assign_ttl_60d_create" }
    );

    // 股市系統索引
    await stockMarketCollection.createIndex(
      { symbol: 1, guildId: 1 },
      { unique: true, name: "uniq_stock_symbol_guild" }
    );
    await stockPricesCollection.createIndex(
      { symbol: 1, guildId: 1, timestamp: -1 },
      { name: "stock_prices_symbol_guild_time" }
    );
    await stockPricesCollection.createIndex(
      { timestamp: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "stock_prices_ttl_30d" }
    );
    await userPortfolioCollection.createIndex(
      { userId: 1, guildId: 1, symbol: 1 },
      { unique: true, name: "uniq_portfolio_user_guild_symbol" }
    );
    await userPortfolioCollection.createIndex(
      { guildId: 1, symbol: 1 },
      { name: "portfolio_guild_symbol" }
    );
    await stockTransactionsCollection.createIndex(
      { userId: 1, guildId: 1, timestamp: -1 },
      { name: "stock_tx_user_guild_time" }
    );
    await stockTransactionsCollection.createIndex(
      { guildId: 1, symbol: 1, timestamp: -1 },
      { name: "stock_tx_guild_symbol_time" }
    );
    await stockTransactionsCollection.createIndex(
      { timestamp: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "stock_tx_ttl_90d" }
    );
    await stockEventsCollection.createIndex(
      { guildId: 1, timestamp: -1 },
      { name: "stock_events_guild_time" }
    );
    await stockEventsCollection.createIndex(
      { guildId: 1, eventId: 1, timestamp: -1 },
      { name: "stock_events_guild_eventId_time" }
    );
    await stockEventDefsCollection.createIndex(
      { guildId: 1, id: 1 },
      { unique: true, name: "stock_event_defs_guild_id" }
    );
    await stockBroadcastCollection.createIndex(
      { guildId: 1 },
      { unique: true, name: "stock_broadcast_guild" }
    );
    await stockShortsCollection.createIndex(
      { userId: 1, guildId: 1, symbol: 1 },
      { unique: true, name: "uniq_shorts_user_guild_symbol" }
    );
    await stockShortsCollection.createIndex(
      { guildId: 1, symbol: 1 },
      { name: "shorts_guild_symbol" }
    );
    await stockTreasuryCollection.createIndex(
      { guildId: 1 },
      { unique: true, name: "uniq_treasury_guild" }
    );
    await stockInsiderTipsCollection.createIndex(
      { userId: 1, guildId: 1, createdAt: -1 },
      { name: "insider_user_guild_time" }
    );
    await stockInsiderTipsCollection.createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "insider_ttl_30d" }
    );
    // 最強操盤手歷屆紀錄：一個 guild 一週一筆，名人堂要長期查得到，不設 TTL
    await stockKingHistoryCollection.createIndex(
      { guildId: 1, weekStart: -1 },
      { unique: true, name: "uniq_stock_king_guild_week" }
    );
    await stockKingHistoryCollection.createIndex(
      { guildId: 1, userId: 1 },
      { name: "stock_king_guild_user" }
    );

    // 推薦頻道索引（type 過濾 + 全文搜尋）
    await recommendationsCollection.createIndex(
      { messageId: 1 },
      { unique: true, name: "uniq_rec_messageId" },
    );
    await recommendationsCollection.createIndex(
      { guildId: 1, type: 1, createdAt: -1 },
      { name: "rec_guild_type_time" },
    );
    await recommendationsCollection.createIndex(
      { guildId: 1, area: 1 },
      { name: "rec_guild_area" },
    );
    await recommendationsCollection.createIndex(
      { keywords: 1 },
      { name: "rec_keywords" },
    );

    // 成員自辦活動索引
    await hostedEventsCollection.createIndex(
      { eventId: 1 },
      { unique: true, name: "uniq_hosted_event_id" }
    );
    await hostedEventsCollection.createIndex(
      { guildId: 1, status: 1, createdAt: -1 },
      { name: "hosted_event_guild_status_time" }
    );
    await hostedEventsCollection.createIndex(
      { messageId: 1 },
      { sparse: true, name: "hosted_event_messageId" }
    );
    await hostedEventsCollection.createIndex(
      { hostId: 1, guildId: 1, status: 1 },
      { name: "hosted_event_host_status" }
    );

    // 活動募資錢包：贊助明細（退款、明細列表都靠 eventId 查）
    await eventFundDonationsCollection.createIndex(
      { eventId: 1, userId: 1 },
      { name: "fund_donation_event_user" }
    );
    await eventFundDonationsCollection.createIndex(
      { eventId: 1, refundedAt: 1 },
      { name: "fund_donation_event_refunded" }
    );

    // 邀請追蹤索引
    await inviteCacheCollection.createIndex(
      { guildId: 1, code: 1 },
      { unique: true, name: "uniq_invite_cache_guild_code" }
    );
    await inviteRecordsCollection.createIndex(
      { guildId: 1, inviteeId: 1 },
      { unique: true, name: "uniq_invite_records_guild_invitee" }
    );
    await inviteRecordsCollection.createIndex(
      { guildId: 1, inviterId: 1, status: 1 },
      { name: "invite_records_guild_inviter_status" }
    );

    // 有獎問答索引
    await quizGamesCollection.createIndex(
      { quizId: 1 },
      { unique: true, name: "uniq_quiz_id" }
    );
    await quizGamesCollection.createIndex(
      { status: 1, endsAt: 1 },
      { name: "quiz_status_endsAt" }
    );
    await quizGamesCollection.createIndex(
      { messageId: 1 },
      { sparse: true, name: "quiz_messageId" }
    );

    // 挖礦系統索引
    await miningProfilesCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_mining_user_guild" }
    );

    // 釣魚系統索引（Phase S4）
    await fishLogsCollection.createIndex(
      { guild_id: 1, ts: -1 },
      { name: "fish_logs_guild_time" }
    ).catch((e) => logger.warn(`FishLogs index: ${e.message}`));

    // 農場系統索引（Phase D）：每位玩家每地塊唯一；cron 用 status + 時間索引掃過期
    await farmPlotsCollection.createIndex(
      { userId: 1, guildId: 1, plotIndex: 1 },
      { unique: true, name: "uniq_farm_user_guild_plot" }
    ).catch((e) => logger.warn(`FarmPlots uniq index: ${e.message}`));
    await farmPlotsCollection.createIndex(
      { status: 1, ready_at: 1 },
      { name: "farm_status_ready" }
    ).catch((e) => logger.warn(`FarmPlots ready 索引: ${e.message}`));
    await farmPlotsCollection.createIndex(
      { status: 1, expires_at: 1 },
      { name: "farm_status_expiry" }
    ).catch((e) => logger.warn(`FarmPlots expiry 索引: ${e.message}`));

    // BOSS 共鬥索引（Phase C）
    await bossEventsCollection.createIndex(
      { guild_id: 1, status: 1 },
      { name: "boss_guild_status" }
    ).catch((e) => logger.warn(`BossEvents guild_status: ${e.message}`));
    await bossEventsCollection.createIndex(
      { status: 1, ends_at: 1 },
      { name: "boss_status_ends" }
    ).catch((e) => logger.warn(`BossEvents status_ends: ${e.message}`));
    // 血量換算要撈「最近幾場的參戰人數」
    await bossEventsCollection.createIndex(
      { guild_id: 1, started_at: -1 },
      { name: "boss_guild_started" }
    ).catch((e) => logger.warn(`BossEvents guild_started: ${e.message}`));
    await bossDamageLogsCollection.createIndex(
      { boss_id: 1, user_id: 1 },
      { name: "boss_dmg_boss_user" }
    ).catch((e) => logger.warn(`BossDamageLogs boss_user: ${e.message}`));
    await bossDamageLogsCollection.createIndex(
      { boss_id: 1, ts: -1 },
      { name: "boss_dmg_boss_ts" }
    ).catch((e) => logger.warn(`BossDamageLogs boss_ts: ${e.message}`));
    await bossDamageLogsCollection.createIndex(
      { ts: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "boss_dmg_ttl_90d" }
    ).catch((e) => logger.warn(`BossDamageLogs TTL: ${e.message}`));
    await bossPlayerStatsCollection.createIndex(
      { boss_id: 1, user_id: 1 },
      { unique: true, name: "boss_pstats_boss_user" }
    ).catch((e) => logger.warn(`BossPlayerStats boss_user: ${e.message}`));
    await bossPlayerStatsCollection.createIndex(
      { guild_id: 1, user_id: 1, fight_started_at: -1 },
      { name: "boss_pstats_guild_user_started" }
    ).catch((e) => logger.warn(`BossPlayerStats guild_user_started: ${e.message}`));
    await bossSummonStateCollection.createIndex(
      { guild_id: 1 },
      { unique: true, name: "boss_summon_guild" }
    ).catch((e) => logger.warn(`BossSummonState guild: ${e.message}`));
    // 公會系統索引（Phase A）
    await guildsClubCollection.createIndex(
      { guild_club_id: 1 },
      { unique: true, name: "uniq_gc_id" }
    ).catch((e) => logger.warn(`GuildsClub id: ${e.message}`));
    // 同伺服器、未解散公會的名稱不可重複；已解散的允許同名（歷史保留）
    await guildsClubCollection.createIndex(
      { guildId: 1, name: 1 },
      {
        unique: true,
        partialFilterExpression: { disbanded_at: null },
        name: "uniq_gc_guild_name_active",
      }
    ).catch((e) => logger.warn(`GuildsClub name: ${e.message}`));
    await guildsClubCollection.createIndex(
      { guildId: 1, disbanded_at: 1, treasury: -1 },
      { name: "gc_guild_disbanded_treasury" }
    ).catch((e) => logger.warn(`GuildsClub rank: ${e.message}`));

    // 成員：一個玩家在同伺服器最多屬於一個公會
    await guildClubMembersCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_gcm_user_guild" }
    ).catch((e) => logger.warn(`GuildClubMembers uniq: ${e.message}`));
    await guildClubMembersCollection.createIndex(
      { guild_club_id: 1 },
      { name: "gcm_club" }
    ).catch((e) => logger.warn(`GuildClubMembers club: ${e.message}`));

    // 金庫流水：90 天 TTL
    await guildClubLogsCollection.createIndex(
      { guild_club_id: 1, createdAt: -1 },
      { name: "gcl_club_time" }
    ).catch((e) => logger.warn(`GuildClubLogs idx: ${e.message}`));
    // 防洗錢冷卻查詢：(user_id, source, createdAt -1) 取最後一筆 leave / kicked / disbanded
    await guildClubLogsCollection.createIndex(
      { user_id: 1, source: 1, createdAt: -1 },
      { name: "gcl_user_source_time", sparse: true }
    ).catch((e) => logger.warn(`GuildClubLogs user_source idx: ${e.message}`));
    await guildClubLogsCollection.createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "gcl_ttl_90d" }
    ).catch((e) => logger.warn(`GuildClubLogs TTL: ${e.message}`));

    // 邀請：pending 查詢 + 過期自動清
    await guildClubInvitationsCollection.createIndex(
      { invitee_id: 1, guildId: 1, status: 1 },
      { name: "gci_invitee_status" }
    ).catch((e) => logger.warn(`GuildClubInvitations idx: ${e.message}`));
    await guildClubInvitationsCollection.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "gci_ttl" }
    ).catch((e) => logger.warn(`GuildClubInvitations TTL: ${e.message}`));

    // 申請：會長列出 pending + 防同玩家重複申請同公會
    await guildClubApplicationsCollection.createIndex(
      { guild_club_id: 1, status: 1, createdAt: -1 },
      { name: "gca_club_status" }
    ).catch((e) => logger.warn(`GuildClubApplications idx: ${e.message}`));
    await guildClubApplicationsCollection.createIndex(
      { applicant_id: 1, guildId: 1, status: 1 },
      { name: "gca_applicant_status" }
    ).catch((e) => logger.warn(`GuildClubApplications applicant: ${e.message}`));
    await guildClubApplicationsCollection.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "gca_ttl" }
    ).catch((e) => logger.warn(`GuildClubApplications TTL: ${e.message}`));

    // 週任務領取：(公會、任務、週期) 唯一防重複領取
    await guildClubQuestClaimsCollection.createIndex(
      { guild_club_id: 1, questId: 1, period: 1 },
      { unique: true, name: "uniq_gcqc_club_quest_period" }
    ).catch((e) => logger.warn(`GuildClubQuestClaims uniq: ${e.message}`));

    // BOSS 公會貢獻：(userId, guildId) 唯一，累計 + 週度
    await guildClubContributionsCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_gcc_user_guild" }
    ).catch((e) => logger.warn(`GuildClubContributions uniq: ${e.message}`));
    await guildClubContributionsCollection.createIndex(
      { guild_club_id: 1, weekKey: 1, weeklyContribution: -1 },
      { name: "gcc_club_week_rank" }
    ).catch((e) => logger.warn(`GuildClubContributions rank: ${e.message}`));
    await guildClubContributionsCollection.createIndex(
      { guild_club_id: 1, totalContribution: -1 },
      { name: "gcc_club_total_rank" }
    ).catch((e) => logger.warn(`GuildClubContributions total: ${e.message}`));

    // 公會倉庫：(公會, 物品) 唯一
    await guildClubWarehouseCollection.createIndex(
      { guild_club_id: 1, item_id: 1 },
      { unique: true, name: "uniq_gcw_club_item" }
    ).catch((e) => logger.warn(`GuildClubWarehouse uniq: ${e.message}`));

    // 倉庫流水：90 天 TTL；公會時間軸 + 24h 自存自領查詢用
    await guildClubWarehouseLogsCollection.createIndex(
      { guild_club_id: 1, created_at: -1 },
      { name: "gcwl_club_time" }
    ).catch((e) => logger.warn(`GuildClubWarehouseLogs idx: ${e.message}`));
    await guildClubWarehouseLogsCollection.createIndex(
      { user_id: 1, item_id: 1, action: 1, created_at: -1 },
      { name: "gcwl_user_item_action" }
    ).catch((e) => logger.warn(`GuildClubWarehouseLogs user_item idx: ${e.message}`));
    await guildClubWarehouseLogsCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "gcwl_ttl_90d" }
    ).catch((e) => logger.warn(`GuildClubWarehouseLogs TTL: ${e.message}`));

    // 每日領取額度：(userId, guildId, day_key) 唯一；7 天 TTL 自動清舊
    await guildClubWarehouseDailyCollection.createIndex(
      { user_id: 1, guildId: 1, day_key: 1 },
      { unique: true, name: "uniq_gcwd_user_guild_day" }
    ).catch((e) => logger.warn(`GuildClubWarehouseDaily uniq: ${e.message}`));
    await guildClubWarehouseDailyCollection.createIndex(
      { updated_at: 1 },
      { expireAfterSeconds: 7 * 24 * 60 * 60, name: "gcwd_ttl_7d" }
    ).catch((e) => logger.warn(`GuildClubWarehouseDaily TTL: ${e.message}`));

    // 世界事件索引
    await worldEventsCollection.createIndex(
      { event_db_id: 1 },
      { unique: true, name: "uniq_we_event_db_id" }
    ).catch((e) => logger.warn(`WorldEvents id: ${e.message}`));
    await worldEventsCollection.createIndex(
      { state: 1, ends_at: 1 },
      { name: "we_state_ends_at" }
    ).catch((e) => logger.warn(`WorldEvents state: ${e.message}`));
    await worldEventsCollection.createIndex(
      { event_id: 1, ended_at: -1 },
      { name: "we_event_ended_at" }
    ).catch((e) => logger.warn(`WorldEvents cooldown: ${e.message}`));
    await worldEventContributionsCollection.createIndex(
      { event_db_id: 1, created_at: -1 },
      { name: "wec_event_time" }
    ).catch((e) => logger.warn(`WorldEventContributions idx: ${e.message}`));
    await worldEventContributionsCollection.createIndex(
      { user_id: 1, created_at: -1 },
      { name: "wec_user_time" }
    ).catch((e) => logger.warn(`WorldEventContributions user: ${e.message}`));
    await worldEventContributionsCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "wec_ttl_90d" }
    ).catch((e) => logger.warn(`WorldEventContributions TTL: ${e.message}`));
    await worldEventAnnouncementsCollection.createIndex(
      { event_db_id: 1, phase: 1 },
      { unique: true, name: "uniq_wea_event_phase" }
    ).catch((e) => logger.warn(`WorldEventAnnouncements uniq: ${e.message}`));
    await worldEventAnnouncementsCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 30 * 24 * 60 * 60, name: "wea_ttl_30d" }
    ).catch((e) => logger.warn(`WorldEventAnnouncements TTL: ${e.message}`));

    await fishLogsCollection.createIndex(
      { ts: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "fish_logs_ttl_90d" }
    ).catch((e) => logger.warn(`FishLogs TTL index: ${e.message}`));
    // 挖礦記錄：排行榜 / 成就 / 彩虹石計數用，TTL 90 天
    await mineLogsCollection.createIndex(
      { guild_id: 1, ts: -1 },
      { name: "mine_logs_guild_time" }
    );
    await mineLogsCollection.createIndex(
      { guild_id: 1, ore: 1, ts: -1 },
      { name: "mine_logs_guild_ore_time" }
    );
    await mineLogsCollection.createIndex(
      { ts: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "mine_logs_ttl_90d" }
    );

    // 打工系統索引
    await workProfilesCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_work_user_guild" }
    );

    // 決鬥對局索引：同 guild 同 duelId 唯一；逾時掃描靠 (status, expires_at)
    await duelGamesCollection.createIndex(
      { duel_id: 1 },
      { unique: true, name: "uniq_duel_id" }
    );
    await duelGamesCollection.createIndex(
      { guild_id: 1, challenger_id: 1, status: 1 },
      { name: "duel_guild_challenger_status" }
    );
    await duelGamesCollection.createIndex(
      { status: 1, expires_at: 1 },
      { name: "duel_status_expiry" }
    );
    await duelGamesCollection.createIndex(
      { updated_at: 1 },
      { expireAfterSeconds: 7 * 24 * 60 * 60, name: "duel_ttl_7d" }
    );

    // 盜賊系統索引
    // 惡名 / 防身狀態：(userId, guildId) 唯一
    await theftProfilesCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "uniq_theft_profile_user_guild" }
    ).catch((e) => logger.warn(`TheftProfiles uniq: ${e.message}`));
    // 通緝榜：一人同時只有一筆 active 通緝（partial unique）；榜單排序 + cron 掃到期
    await wantedListCollection.createIndex(
      { userId: 1, guildId: 1, status: 1 },
      {
        unique: true,
        partialFilterExpression: { status: "wanted" },
        name: "uniq_wanted_active",
      }
    ).catch((e) => logger.warn(`WantedList active uniq: ${e.message}`));
    await wantedListCollection.createIndex(
      { guildId: 1, status: 1, bounty: -1 },
      { name: "wanted_guild_status_bounty" }
    ).catch((e) => logger.warn(`WantedList list idx: ${e.message}`));
    await wantedListCollection.createIndex(
      { status: 1, expires_at: 1 },
      { name: "wanted_status_expiry" }
    ).catch((e) => logger.warn(`WantedList expiry idx: ${e.message}`));
    // 竊案 / 追捕紀錄：每日計數、同對象冷卻、報案查兇手；90 天 TTL
    await theftLogsCollection.createIndex(
      { guildId: 1, type: 1, actor_id: 1, ts: -1 },
      { name: "theft_logs_actor" }
    ).catch((e) => logger.warn(`TheftLogs actor idx: ${e.message}`));
    await theftLogsCollection.createIndex(
      { guildId: 1, type: 1, target_id: 1, success: 1, ts: -1 },
      { name: "theft_logs_target" }
    ).catch((e) => logger.warn(`TheftLogs target idx: ${e.message}`));
    await theftLogsCollection.createIndex(
      { ts: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "theft_logs_ttl_90d" }
    ).catch((e) => logger.warn(`TheftLogs TTL: ${e.message}`));

    await townProfilesCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, name: "town_profiles_user_guild" }
    ).catch((e) => logger.warn(`TownProfiles uniq: ${e.message}`));
    await sortieTripsCollection.createIndex(
      { userId: 1, guildId: 1 },
      { unique: true, partialFilterExpression: { open: true }, name: "sortie_one_open_trip" }
    ).catch((e) => logger.warn(`SortieTrips uniq: ${e.message}`));
    await sortieTripsCollection.createIndex(
      { userId: 1, guildId: 1, day: 1 },
      { name: "sortie_user_day" }
    ).catch((e) => logger.warn(`SortieTrips day: ${e.message}`));
    await sortieTripsCollection.createIndex(
      { open: 1, expires_at: 1 },
      { name: "sortie_open_expiry" }
    ).catch((e) => logger.warn(`SortieTrips expiry: ${e.message}`));
    await sortieTripsCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "sortie_ttl_90d" }
    ).catch((e) => logger.warn(`SortieTrips TTL: ${e.message}`));
    await commissionsCollection.createIndex(
      { commission_id: 1 },
      { unique: true, name: "commissions_id" }
    ).catch((e) => logger.warn(`Commissions id: ${e.message}`));
    await commissionsCollection.createIndex(
      { guildId: 1, status: 1, created_at: -1 },
      { name: "commissions_board" }
    ).catch((e) => logger.warn(`Commissions board: ${e.message}`));
    await commissionsCollection.createIndex(
      { requesterId: 1, guildId: 1, status: 1 },
      { name: "commissions_requester" }
    ).catch((e) => logger.warn(`Commissions requester: ${e.message}`));
    await commissionsCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "commissions_ttl_90d" }
    ).catch((e) => logger.warn(`Commissions TTL: ${e.message}`));
    await guildShopPurchasesCollection.createIndex(
      { userId: 1, guildId: 1, week: 1 },
      { unique: true, name: "guild_shop_user_week" }
    ).catch((e) => logger.warn(`GuildShopPurchases uniq: ${e.message}`));
    await guildShopPurchasesCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 60 * 24 * 60 * 60, name: "guild_shop_ttl_60d" }
    ).catch((e) => logger.warn(`GuildShopPurchases TTL: ${e.message}`));
    await feastsCollection.createIndex(
      { feast_id: 1 },
      { unique: true, name: "feasts_id" }
    ).catch((e) => logger.warn(`Feasts id: ${e.message}`));
    await feastsCollection.createIndex(
      { status: 1, closes_at: 1 },
      { name: "feasts_due" }
    ).catch((e) => logger.warn(`Feasts due: ${e.message}`));
    await feastsCollection.createIndex(
      { guildId: 1, created_at: -1 },
      { name: "feasts_guild_recent" }
    ).catch((e) => logger.warn(`Feasts recent: ${e.message}`));
    await feastsCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "feasts_ttl_90d" }
    ).catch((e) => logger.warn(`Feasts TTL: ${e.message}`));
    await feastSlotsCollection.createIndex(
      { guildId: 1, tier: 1 },
      { unique: true, name: "feast_slots_uniq" }
    ).catch((e) => logger.warn(`FeastSlots uniq: ${e.message}`));
    await caravansCollection.createIndex(
      { caravan_id: 1 },
      { unique: true, name: "caravans_id" }
    ).catch((e) => logger.warn(`Caravans id: ${e.message}`));
    await caravansCollection.createIndex(
      { status: 1, departs_at: 1 },
      { name: "caravans_due" }
    ).catch((e) => logger.warn(`Caravans due: ${e.message}`));
    await caravansCollection.createIndex(
      { guildId: 1, week: 1 },
      { name: "caravans_week" }
    ).catch((e) => logger.warn(`Caravans week: ${e.message}`));
    await caravansCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "caravans_ttl_90d" }
    ).catch((e) => logger.warn(`Caravans TTL: ${e.message}`));
    await expeditionsCollection.createIndex(
      { exp_id: 1 },
      { unique: true, name: "expeditions_id" }
    ).catch((e) => logger.warn(`Expeditions uniq: ${e.message}`));
    await expeditionsCollection.createIndex(
      { guildId: 1, status: 1, expires_at: 1 },
      { name: "expeditions_open" }
    ).catch((e) => logger.warn(`Expeditions open: ${e.message}`));
    await expeditionsCollection.createIndex(
      { created_at: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "expeditions_ttl_90d" }
    ).catch((e) => logger.warn(`Expeditions ttl: ${e.message}`));

    // 地下城戰鬥紀錄索引（Phase H+）：玩家近期戰鬥 / 主題統計 / TTL 30 天
    await dungeonRunsCollection.createIndex(
      { user_id: 1, ended_at: -1 },
      { name: "dungeon_runs_user_time" }
    ).catch((e) => logger.warn(`DungeonRuns user_time: ${e.message}`));
    await dungeonRunsCollection.createIndex(
      { user_id: 1, theme: 1, floor: 1, ended_at: -1 },
      { name: "dungeon_runs_user_theme_floor" }
    ).catch((e) => logger.warn(`DungeonRuns user_theme_floor: ${e.message}`));
    await dungeonRunsCollection.createIndex(
      { guild_id: 1, theme: 1, floor: 1, ended_at: -1 },
      { name: "dungeon_runs_guild_theme_floor" }
    ).catch((e) => logger.warn(`DungeonRuns guild_theme_floor: ${e.message}`));
    await dungeonRunsCollection.createIndex(
      { run_id: 1 },
      { unique: true, name: "uniq_dungeon_run_id" }
    ).catch((e) => logger.warn(`DungeonRuns run_id: ${e.message}`));
    // mini-BOSS 戰鬥用 is_milestone 標記，TTL 跳過（紀念意義 1 年由 cron 自行清）。
    // partialFilterExpression 不支援 $ne（Mongo 會展開成 $not → 直接拒收），
    // 而 is_milestone 每筆一定有且為 boolean（見 dungeonService `!!isMiniBoss`），
    // 所以用等值 { is_milestone: false } 就等同「非里程碑才走 TTL」。
    await dungeonRunsCollection.createIndex(
      { ended_at: 1 },
      {
        expireAfterSeconds: 30 * 24 * 60 * 60,
        name: "dungeon_runs_ttl_30d",
        partialFilterExpression: { is_milestone: false },
      }
    ).catch((e) => logger.warn(`DungeonRuns TTL: ${e.message}`));

    // 傳說之劍斷裂紀錄：雙週榜聚合 (guild, broken_at)；TTL 依 config（預設 120 天）
    const swordBreakTtlDays =
      require("../config").dungeon?.swordBreaker?.breakLogTtlDays || 120;
    await swordBreaksCollection.createIndex(
      { guild_id: 1, broken_at: -1 },
      { name: "sword_breaks_guild_time" }
    ).catch((e) => logger.warn(`SwordBreaks guild_time: ${e.message}`));
    await swordBreaksCollection.createIndex(
      { guild_id: 1, user_id: 1, broken_at: -1 },
      { name: "sword_breaks_guild_user_time" }
    ).catch((e) => logger.warn(`SwordBreaks guild_user_time: ${e.message}`));
    await swordBreaksCollection.createIndex(
      { broken_at: 1 },
      { expireAfterSeconds: swordBreakTtlDays * 24 * 60 * 60, name: "sword_breaks_ttl" }
    ).catch((e) => logger.warn(`SwordBreaks TTL: ${e.message}`));

    // 市集索引：(guild, listing_id) 唯一；cron 用 (status, expires_at)；type 篩選
    await marketListingsCollection.createIndex(
      { guild_id: 1, listing_id: 1 },
      { unique: true, name: "uniq_market_guild_listing" }
    ).catch((e) => logger.warn(`MarketListings uniq 索引：${e.message}`));
    await marketListingsCollection.createIndex(
      { guild_id: 1, status: 1, expires_at: 1 },
      { name: "market_guild_status_expiry" }
    ).catch((e) => logger.warn(`MarketListings status 索引：${e.message}`));
    await marketListingsCollection.createIndex(
      { guild_id: 1, listing_type: 1, status: 1 },
      { name: "market_guild_type_status" }
    ).catch((e) => logger.warn(`MarketListings type 索引：${e.message}`));
    await marketListingsCollection.createIndex(
      { guild_id: 1, seller_id: 1, status: 1 },
      { name: "market_guild_seller_status" }
    ).catch((e) => logger.warn(`MarketListings seller 索引：${e.message}`));
    await marketListingsCollection.createIndex(
      { settled_at: 1 },
      { expireAfterSeconds: 7 * 24 * 60 * 60, name: "market_ttl_7d", sparse: true }
    ).catch((e) => logger.warn(`MarketListings TTL 索引：${e.message}`));

    // 市集成交樣本索引：依物品查近期單價；90 天 TTL 自動清
    await marketSalesCollection.createIndex(
      { guildId: 1, item_type: 1, item_key: 1, settledAt: -1 },
      { name: "market_sales_item_time" }
    ).catch((e) => logger.warn(`MarketSales item 索引：${e.message}`));
    await marketSalesCollection.createIndex(
      { settledAt: 1 },
      { expireAfterSeconds: 90 * 24 * 60 * 60, name: "market_sales_ttl_90d" }
    ).catch((e) => logger.warn(`MarketSales TTL 索引：${e.message}`));

    // 交易所掛單索引
    await barterListingsCollection.createIndex(
      { guild_id: 1, listing_id: 1 },
      { unique: true, name: "uniq_barter_guild_listing" }
    ).catch((e) => logger.warn(`BarterListings uniq 索引：${e.message}`));
    await barterListingsCollection.createIndex(
      { guild_id: 1, status: 1, created_at: -1 },
      { name: "barter_guild_status_created" }
    ).catch((e) => logger.warn(`BarterListings status 索引：${e.message}`));
    await barterListingsCollection.createIndex(
      { guild_id: 1, seller_id: 1, status: 1 },
      { name: "barter_guild_seller_status" }
    ).catch((e) => logger.warn(`BarterListings seller 索引：${e.message}`));
    await barterListingsCollection.createIndex(
      { settled_at: 1 },
      { expireAfterSeconds: 7 * 24 * 60 * 60, name: "barter_ttl_7d", sparse: true }
    ).catch((e) => logger.warn(`BarterListings TTL 索引：${e.message}`));

    // 退款信箱：mail_id 唯一；玩家查信靠 (user, guild) 索引；不設 TTL（玩家未領就一直留著）
    await marketplaceMailboxCollection.createIndex(
      { mail_id: 1 },
      { unique: true, name: "uniq_mailbox_id" }
    ).catch((e) => logger.warn(`MarketplaceMailbox uniq 索引：${e.message}`));
    await marketplaceMailboxCollection.createIndex(
      { user_id: 1, guild_id: 1, created_at: 1 },
      { name: "mailbox_user_guild_time" }
    ).catch((e) => logger.warn(`MarketplaceMailbox user 索引：${e.message}`));

    await gameRoomsCollection.createIndex(
      { threadId: 1 },
      { unique: true, name: "uniq_gameroom_thread" }
    ).catch((e) => logger.warn(`GameRooms thread 索引：${e.message}`));
    await gameRoomsCollection.createIndex(
      { guildId: 1, ownerId: 1, status: 1 },
      { name: "gameroom_owner_status" }
    ).catch((e) => logger.warn(`GameRooms owner 索引：${e.message}`));
  } catch (indexError) {
    logger.warn(
      `Failed to create LevelSystem indexes:\n${errMessage(indexError)}`);
  }

  // 一次性遷移：把舊版存在 MiningProfiles 的稱號解鎖清單搬到 UserLevels.gameTitles
  // （稱號系統已改為遊戲區共用，存於 UserLevels）。idempotent，沒資料就不動。
  try {
    const legacy = await miningProfilesCollection
      .find({ unlocked_titles: { $exists: true, $ne: [] } })
      .project({ userId: 1, guildId: 1, unlocked_titles: 1 })
      .toArray();
    let migrated = 0;
    for (const p of legacy) {
      const titles = (p.unlocked_titles || []).filter(
        (t: string) => t && t !== "novice_miner",
      );
      if (!titles.length) continue;
      await userLevelsCollection.updateOne(
        { userId: p.userId, guildId: p.guildId },
        { $addToSet: { gameTitles: { $each: titles } }, $set: { updatedAt: new Date() } },
        { upsert: true }
      );
      migrated += 1;
    }
    if (migrated > 0) {
      logger.info(`[DATA] 遊戲稱號遷移：搬移 ${migrated} 位玩家的稱號到 UserLevels`);
    }
    // 清掉 MiningProfiles 上已搬走的稱號欄位（保留 weekly_champion_count / lifetime_ore）
    await miningProfilesCollection.updateMany(
      { $or: [{ unlocked_titles: { $exists: true } }, { active_title: { $exists: true } }] },
      { $unset: { unlocked_titles: "", active_title: "" } }
    );
  } catch (migrateError) {
    logger.warn(`遊戲稱號遷移失敗：${errMessage(migrateError)}`);
  }

  // 修補：舊版採集陷阱把 HP 打到 0 時錯把 hp_updated_at 設為 0，被 resolveHp 當成
  // 「滿血、計時停擺」而永不自然回復，玩家會卡在 0 HP。滿血玩家 hp_current 不可能為 0，
  // 故 hp_current:0 + hp_updated_at:0 必為卡住的受害者，重新啟動回復計時。idempotent。
  try {
    const stuck = await miningProfilesCollection.updateMany(
      { hp_current: 0, hp_updated_at: 0 },
      { $set: { hp_updated_at: Date.now(), updatedAt: new Date() } }
    );
    if (stuck.modifiedCount > 0) {
      logger.info(`[DATA] HP 回復修補：重啟 ${stuck.modifiedCount} 位玩家的自然回復計時`);
    }
  } catch (migrateError) {
    logger.warn(`HP 回復修補失敗：${errMessage(migrateError)}`);
  }

  // 一次性遷移：把 UserLevels.cardAccent 對應的等級卡顏色補進 UserInventory，
  // 並標記為 equipped。/level cardtheme 已下線改由商店購買，此遷移確保舊用戶
  // 不會因為下線而失去手動設定過的顏色。idempotent。
  try {
    const accentDocs = await userLevelsCollection
      // $nin 要同時排掉「沒設定」的三種歷史值（null / 空字串 / default）
      .find({ cardAccent: { $exists: true, $nin: [null, "", "default"] as unknown as string[] } })
      .project({ userId: 1, guildId: 1, cardAccent: 1 })
      .toArray();
    const accentNameMap = {
      pink: "粉紅",
      blue: "海藍",
      gold: "金箔",
      mint: "薄荷",
      mono: "墨黑",
    };
    let accentMigrated = 0;
    for (const u of accentDocs) {
      const key = u.cardAccent as keyof typeof accentNameMap;
      if (!accentNameMap[key]) continue;
      const itemId = `accent_${key}`;
      const exists = await userInventoryCollection.findOne({
        userId: u.userId,
        guildId: u.guildId,
        itemId,
        type: "card_accent",
      });
      if (exists) {
        if (!exists.equipped) {
          await userInventoryCollection.updateOne(
            { _id: exists._id },
            { $set: { equipped: true, updatedAt: new Date() } }
          );
        }
        continue;
      }
      const now = new Date();
      await userInventoryCollection.insertOne({
        userId: u.userId,
        guildId: u.guildId,
        itemId,
        name: accentNameMap[key],
        type: "card_accent",
        payload: { themeKey: key },
        equipped: true,
        expiresAt: null,
        acquiredAt: now,
        updatedAt: now,
      });
      accentMigrated += 1;
    }
    if (accentMigrated > 0) {
      logger.info(
        `[DATA] 等級卡顏色遷移：補發 ${accentMigrated} 位玩家的顏色到背包`
          );
    }
  } catch (migrateError) {
    logger.warn(
      `等級卡顏色遷移失敗：${errMessage(migrateError)}`);
  }

  // 確認有多少飲料店資料
  const beverageStoreCount = await collection.distinct("beverageStore", {
    category: "beverage",
  });
  logger.info(`[DATA] Found ${beverageStoreCount.length} beverage stores in database`);
}
