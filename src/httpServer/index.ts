import express, { type ErrorRequestHandler } from "express";
import type { Client } from "discord.js";
import type { Server } from "node:http";

import createFlushChatScoreHandler = require("./flushChatScore");
import createDonationSessionHandler = require("./donationSession");
import createDonationGrantHandler = require("./donationGrant");
import createLeaderboardRouter = require("./leaderboardApi");
import createStocksRouter = require("./stocksApi");
import createDashboardQueryRouter = require("./dashboardQueryApi");
import createGuildClubsRouter = require("./guildClubsApi");
import createAdminMeHandler = require("./adminMe");
import createAdminDonationRouter = require("./adminDonationApi");
import createAdminUsersRouter = require("./adminUsersApi");
import createAdminCronRouter = require("./adminCronApi");
import createAdminEconomyRouter = require("./adminEconomyApi");
import createGuildSettingsRouter = require("./guildSettingsApi");
import createGameMetricsRouter = require("./gameMetricsApi");
import createPublicProfileHandler = require("./publicProfileApi");
import requireAdmin = require("./middleware/requireAdmin");
import requireDatabase = require("./middleware/requireDatabase");
import logger = require("../utils/logger");
import { snapshot, type SourceSnapshot } from "../utils/errorTracker";
import * as eventLoopMonitor from "../utils/eventLoopMonitor";

function startHttpServer(client: Client): Server {
  const app = express();

  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.status(200).json({ ok: true, ready: client.isReady() });
  });

  // 診斷端點：列出最近 N 分鐘各服務 (source) 的成功/失敗次數,
  // 用來找出是哪一塊服務在連續失敗。設 DISCORD_BOT_DIAGNOSTICS_TOKEN
  // 後需附 `x-diagnostics-token` header 才會回應。
  app.get("/diagnostics", (req, res) => {
    const token = process.env.DISCORD_BOT_DIAGNOSTICS_TOKEN;
    if (token) {
      const got = req.header("x-diagnostics-token");
      if (got !== token) {
        return res.status(401).json({ error: "unauthorized" });
      }
    }
    const snap = snapshot();
    const sortedSources = Object.entries(snap.sources)
      .sort(
        ([, a], [, b]) =>
          b.errorsLastWindow - a.errorsLastWindow ||
          b.errorsTotal - a.errorsTotal
      )
      .reduce<Record<string, SourceSnapshot>>((acc, [k, v]) => {
        acc[k] = v;
        return acc;
      }, {});
    res.status(200).json({
      ok: true,
      ready: client.isReady(),
      windowMs: snap.windowMs,
      sources: sortedSources,
      eventLoopDelayMs: eventLoopMonitor.snapshot(),
    });
  });

  // /health 與 /diagnostics 刻意不擋（它們就是用來回報「還沒好」的）。
  app.use("/api", requireDatabase(client));

  app.post("/api/twitch-chat-score", createFlushChatScoreHandler(client));

  // 抖內系統（bibi-website 呼叫）
  app.post("/api/donation/session", createDonationSessionHandler(client));
  app.post("/api/donation/grant", createDonationGrantHandler(client));

  // 排行榜 API（Dashboard 讀取）
  app.use("/api/v1/leaderboard", createLeaderboardRouter(client));

  // 股市 API（Dashboard 股市頁讀取；網站在 Vercel 連不到內網 Mongo，一律走這裡）
  app.use("/api/v1/stocks", createStocksRouter(client));

  // Dashboard 唯讀查詢代理（個人資料頁；需 DASHBOARD_READONLY_SECRET）
  app.use("/api/v1/dashboard", createDashboardQueryRouter(client));

  // 公會排行 API（公開，Phase A）
  app.use("/api/v1/guild_clubs", createGuildClubsRouter(client));

  // 公開玩家卡片 API（無 auth，但會檢查 UserSettings.publicProfile）
  app.get("/api/v1/u/:userId", createPublicProfileHandler(client));

  // Admin API（Dashboard 後台，需 DASHBOARD_ADMIN_SECRET + 使用者具 ManageGuild）
  app.get("/api/v1/admin/me", requireAdmin(client), createAdminMeHandler());
  app.use("/api/v1/admin/donation", createAdminDonationRouter(client));
  app.use("/api/v1/admin/users", createAdminUsersRouter(client));
  app.use("/api/v1/admin/cron", createAdminCronRouter(client));
  app.use("/api/v1/admin/economy", createAdminEconomyRouter(client));

  // 各伺服器的功能開關與通知頻道（網站的伺服器設定頁）
  app.use("/api/v1/guild-settings", createGuildSettingsRouter(client));

  // 遊戲平衡統計（唯讀、無玩家身分；需 GAME_METRICS_TOKEN）
  app.use("/api/v1/game-metrics", createGameMetricsRouter(client));

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    logger.error({ source: "http", err: err.message, stack: err.stack }, "HTTP unhandled error");
    res.status(500).json({ error: "internal" });
  };
  app.use(errorHandler);

  const port = Number(process.env.PORT) || 8080;
  const server = app.listen(port, () => {
    logger.info({ source: "http", port }, "HTTP server listening");
  });

  server.on("error", (err: Error) => {
    logger.error({ source: "http", err: err.message }, "HTTP server error");
  });

  return server;
}

export = startHttpServer;
