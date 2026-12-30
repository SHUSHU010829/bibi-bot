import { PermissionFlagsBits, type GuildMember } from "discord.js";
import type { Request, Response } from "express";

/** 驗 server-to-server 密鑰；沒通過時已經回應，呼叫端直接結束即可。 */
export function checkAdminSecret(req: Request, res: Response): boolean {
  const expectedSecret = process.env.DASHBOARD_ADMIN_SECRET;
  if (!expectedSecret) {
    res.status(503).json({ error: "admin secret not configured" });
    return false;
  }

  const auth = req.headers.authorization || "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!provided || provided !== expectedSecret) {
    res.status(401).json({ error: "unauthorized" });
    return false;
  }
  return true;
}

/** 能不能管理這個伺服器：管理伺服器權限、管理員，或機器人擁有者。 */
export function canManageGuild(member: GuildMember): boolean {
  return (
    member.permissions.has(PermissionFlagsBits.ManageGuild) ||
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    process.env.OWNER_ID === member.id
  );
}
