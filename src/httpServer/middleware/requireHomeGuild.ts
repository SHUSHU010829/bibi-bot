import type { RequestHandler } from "express";
import { isHomeGuild } from "../../features/guildSettings/service";

/** 掛在 requireAdmin 後面：這組路由動到全機器人共用的資料，其他伺服器的管理員不能用。 */
const requireHomeGuild: RequestHandler = (req, res, next) => {
  if (!isHomeGuild(req.admin.guildId)) {
    return res.status(403).json({ error: "home guild only" });
  }
  next();
};

export = requireHomeGuild;
