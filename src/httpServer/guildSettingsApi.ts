import express, { type Request, type RequestHandler, type Router } from "express";
import { OAuth2Scopes, PermissionFlagsBits, type Client, type Guild } from "discord.js";

import { applySettings, needsApply } from "../features/guildSettings/applySettings";
import { commandsForGuild } from "../features/guildSettings/commandRegistry";
import { describeSettings, validateSettings } from "../features/guildSettings/editor";
import { isHomeGuild, isOpenToAll, isServedGuild, saveSettings } from "../features/guildSettings/service";
import { setSupportKey } from "../features/support/apiKey";
import { canManageGuild, checkAdminSecret } from "./middleware/adminAuth";
import requireAdmin = require("./middleware/requireAdmin");
import withAudit = require("./middleware/withAudit");
import { errMessage } from "../utils/errorInfo";
import logger = require("../utils/logger");

const INVITE_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.CreatePrivateThreads,
  PermissionFlagsBits.ManageThreads,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.UseExternalEmojis,
  PermissionFlagsBits.Connect,
  PermissionFlagsBits.MoveMembers,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageRoles,
  // 讀取邀請連結的使用次數，用來發邀請獎勵
  PermissionFlagsBits.ManageGuild,
];

interface ManagedGuildRow {
  id: string;
  name: string;
  icon: string | null;
  memberCount: number;
  home: boolean;
  served: boolean;
}

// 列表要逐一問 Discord「這個人在不在這個伺服器」，短暫快取避免重新整理就撞到速率限制。
// 只影響列表；進入設定頁時仍會即時檢查權限。
const LIST_CACHE_MS = 60_000;
const managedGuilds = new Map<string, { rows: ManagedGuildRow[]; expiresAt: number }>();

const requireServedGuild: RequestHandler = (req, res, next) => {
  if (!isServedGuild(req.admin.guildId)) return res.status(403).json({ error: "guild not served" });
  next();
};

function createGuildSettingsRouter(client: Client): Router {
  const router = express.Router();
  const guildOf = (req: Request): Guild => client.guilds.cache.get(req.admin.guildId)!;

  // GET /api/v1/guild-settings/guilds — 這個使用者能管理、且機器人在裡面的伺服器
  router.get("/guilds", async (req, res, next) => {
    try {
      if (!checkAdminSecret(req, res)) return;
      const userId = req.header("x-admin-user-id")?.trim();
      if (!userId || !/^\d{15,20}$/.test(userId)) return res.status(400).json({ error: "missing userId" });

      const cached = managedGuilds.get(userId);
      const fresh = cached && cached.expiresAt > Date.now() ? cached.rows : null;
      const rows = fresh ?? (await Promise.all(
        client.guilds.cache.map(async (guild) => {
          const member = await guild.members.fetch(userId).catch(() => null);
          if (!member || !canManageGuild(member)) return null;
          return {
            id: guild.id,
            name: guild.name,
            icon: guild.iconURL({ size: 128 }),
            memberCount: guild.memberCount,
            home: isHomeGuild(guild.id),
            served: isServedGuild(guild.id),
          };
        }),
      )).filter((g) => g !== null);
      if (!fresh) {
        for (const [key, entry] of managedGuilds) if (entry.expiresAt <= Date.now()) managedGuilds.delete(key);
        managedGuilds.set(userId, { rows, expiresAt: Date.now() + LIST_CACHE_MS });
      }
      // 只開放給名單內的伺服器時不給邀請連結，加了也不能用
      const inviteUrl = isOpenToAll()
        ? client.generateInvite({
            scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
            permissions: INVITE_PERMISSIONS,
          })
        : null;
      res.json({ ok: true, inviteUrl, guilds: rows });
    } catch (err) {
      next(err);
    }
  });

  router.use(requireAdmin(client), requireServedGuild);

  // GET /api/v1/guild-settings — X-Admin-Guild-Id 指定伺服器
  router.get("/", (req, res) => {
    const guild = guildOf(req);
    res.json({ ok: true, needsSync: needsApply(guild.id), ...describeSettings(guild, req.admin.member) });
  });

  // PUT /api/v1/guild-settings — 整份取代；沒帶到的項目回到預設
  router.put(
    "/",
    withAudit(client, "guild.settings", (req) => ({ targetId: req.admin.guildId, payload: req.body })),
    async (req, res, next) => {
      try {
        const guild = guildOf(req);
        const result = validateSettings(guild, req.admin.member, req.body);
        if (!result.ok) return res.status(400).json({ error: result.error });

        const before = JSON.stringify(commandsForGuild(guild.id));
        await saveSettings(client, guild.id, result.value, req.admin.userId);
        let commandsSynced = true;
        if (needsApply(guild.id) || JSON.stringify(commandsForGuild(guild.id)) !== before) {
          await applySettings(client, guild).catch((e) => {
            commandsSynced = false;
            logger.error({ source: "guild-settings", guildId: guild.id, err: errMessage(e) }, "套用設定失敗");
          });
        }
        res.json({ ok: true, commandsSynced });
      } catch (err) {
        next(err);
      }
    },
  );

  // PUT /api/v1/guild-settings/support-key — { key: string | null }；稽核紀錄不能寫進金鑰
  router.put(
    "/support-key",
    withAudit(client, "guild.supportKey", (req) => ({
      targetId: req.admin.guildId,
      payload: { action: req.body?.key === null ? "clear" : "set" },
    })),
    async (req, res, next) => {
      try {
        const result = await setSupportKey(client, req.admin.guildId, req.body?.key, req.admin.userId);
        if (!result.ok) return res.status(400).json({ error: result.error });
        res.json({ ok: true, hint: result.hint });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

export = createGuildSettingsRouter;
