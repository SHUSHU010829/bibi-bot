import express, { type Request, type RequestHandler, type Router } from "express";
import { OAuth2Scopes, PermissionFlagsBits, type Client, type Guild } from "discord.js";

import { applySettings } from "../features/guildSettings/applySettings";
import { commandsForGuild } from "../features/guildSettings/commandRegistry";
import { describeSettings, validateSettings } from "../features/guildSettings/editor";
import { isHomeGuild, isOpenToAll, isServedGuild, saveSettings } from "../features/guildSettings/service";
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

      const rows = await Promise.all(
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
      );
      // 只開放給名單內的伺服器時不給邀請連結，加了也不能用
      const inviteUrl = isOpenToAll()
        ? client.generateInvite({
            scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
            permissions: INVITE_PERMISSIONS,
          })
        : null;
      res.json({ ok: true, inviteUrl, guilds: rows.filter((g) => g !== null) });
    } catch (err) {
      next(err);
    }
  });

  router.use(requireAdmin(client), requireServedGuild);

  // GET /api/v1/guild-settings — X-Admin-Guild-Id 指定伺服器
  router.get("/", (req, res) => {
    res.json({ ok: true, ...describeSettings(guildOf(req), req.admin.member) });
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
        if (JSON.stringify(commandsForGuild(guild.id)) !== before) {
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

  return router;
}

export = createGuildSettingsRouter;
