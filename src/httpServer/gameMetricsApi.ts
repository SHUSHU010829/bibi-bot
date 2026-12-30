import { createHash, timingSafeEqual } from "node:crypto";
import express, { type Request, type Router } from "express";
import type { Client } from "discord.js";

import { collectGameMetrics } from "../features/metrics/gameMetrics";

// 遊戲平衡用的唯讀統計。只有總數與分布，不含玩家 ID、名稱。
// 用獨立的 GAME_METRICS_TOKEN：外流也碰不到後台與逐筆資料；沒設就整個停用。

const DEFAULT_DAYS = 7;
// CoinTransactions 只留 30 天
const MAX_DAYS = 29;
const CACHE_MS = 5 * 60 * 1000;

const digest = (text: string) => createHash("sha256").update(text).digest();

function tokenMatches(req: Request, expected: string): boolean {
  const auth = req.header("authorization") || "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  return timingSafeEqual(digest(provided), digest(expected));
}

function parseDays(raw: unknown): number {
  const days = Math.floor(Number(raw));
  return days >= 1 ? Math.min(days, MAX_DAYS) : DEFAULT_DAYS;
}

function createGameMetricsRouter(client: Client, collect = collectGameMetrics): Router {
  const router = express.Router();
  const cache = new Map<number, { at: number; body: Promise<unknown> }>();

  router.get("/", async (req, res, next) => {
    const token = process.env.GAME_METRICS_TOKEN?.trim();
    const guildId = process.env.GUILD_ID;
    if (!token || !guildId) return res.status(503).json({ error: "metrics disabled" });
    if (!tokenMatches(req, token)) return res.status(401).json({ error: "unauthorized" });

    const days = parseDays(req.query.days);
    try {
      let hit = cache.get(days);
      if (!hit || Date.now() - hit.at > CACHE_MS) {
        hit = { at: Date.now(), body: collect(client, guildId, days) };
        cache.set(days, hit);
      }
      res.json({ ok: true, ...((await hit.body) as object) });
    } catch (err) {
      cache.delete(days);
      next(err);
    }
  });

  return router;
}

export = createGameMetricsRouter;
