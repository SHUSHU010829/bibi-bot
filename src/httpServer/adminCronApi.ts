import express, { type Router } from "express";
import type { Client } from "discord.js";

import logger = require("../utils/logger");
import requireAdmin = require("./middleware/requireAdmin");
import requireHomeGuild = require("./middleware/requireHomeGuild");
import withAudit = require("./middleware/withAudit");
import { listJobs, getJob, runJobNow } from "../utils/cronRegistry";

function createAdminCronRouter(client: Client): Router {
  const router = express.Router();
  router.use(requireAdmin(client), requireHomeGuild);

  // GET /api/v1/admin/cron/jobs — 列出所有已註冊任務 + 最近一次紀錄
  //
  // lastRun 來源：listJobs() in-memory（每次 runOnce 都會更新）。
  // CronJobLog 只記錄失敗 / 慢的 run（≥3 秒），所以不再從 DB 撈最後一筆，
  // 否則成功的 fast cron 永遠看不到「剛剛跑過」。
  router.get("/jobs", async (_req, res, next) => {
    try {
      res.json({ ok: true, jobs: listJobs() });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/admin/cron/jobs/:name/runs?limit=50
  router.get("/jobs/:name/runs", async (req, res, next) => {
    try {
      const col = client.cronJobLogCollection;
      if (!col) return res.status(503).json({ error: "db not ready" });
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const rows = await col
        .find({ name: req.params.name })
        .sort({ startedAt: -1 })
        .limit(limit)
        .toArray();
      res.json({
        ok: true,
        name: req.params.name,
        registered: Boolean(getJob(req.params.name)),
        rows,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/admin/cron/jobs/:name/run  — Owner only
  router.post(
    "/jobs/:name/run",
    withAudit(client, "cron.run", (req) => ({
      targetId: req.params.name,
      payload: null,
      reason: "manual trigger",
    })),
    async (req, res, next) => {
      try {
        if (!req.admin.isOwner) {
          return res.status(403).json({ error: "owner only" });
        }
        const result = await runJobNow(client, req.params.name);
        if (!result.ok) {
          if (result.error === "job not registered") {
            return res.status(404).json({ error: result.error });
          }
          // error 是 unknown（runner 丟什麼都可能），沿用原本「有 message 就用
          // message，否則整個轉字串」的取法。
          const detail = (result.error as { message?: unknown } | null)?.message;
          return res.status(500).json({
            ok: false,
            error: String(detail || result.error),
          });
        }
        logger.info(
          { source: "admin-cron", adminId: req.admin.userId, name: req.params.name },
          "cron manual run",
        );
        res.json({ ok: true, result: result.result ?? null });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

export = createAdminCronRouter;
