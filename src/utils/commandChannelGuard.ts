import "colors";

import fs = require("fs");
import path = require("path");
import { PermissionFlagsBits } from "discord.js";
import loadModule = require("./loadModule");
import { isModuleFile } from "./moduleFiles";

// 指令模組在頻道判斷用得到的欄位；data 是 SlashCommandBuilder，這裡只讀 name 與
// default_member_permissions（builder 上沒有後者的型別，實際 JSON 會有）。
interface GuardedCommand {
  data?: { name?: string; default_member_permissions?: string | number | bigint | null };
  ephemeral?: boolean;
  skipChannelGuard?: boolean;
  devOnly?: boolean;
  userPermissions?: (string | bigint)[];
  channelBuckets?: string[];
}

const COMMANDS_ROOT = path.join(__dirname, "..", "commands");

// 依資料夾分流到頻道桶：casino 資料夾→賭場頻道、stock→股票頻道、其餘→一般頻道。
const FOLDER_BUCKET: Record<string, string> = {
  casino: "casino",
  stock: "stock",
  mining: "mining",
  fishing: "fishing",
  farm: "farm",
  shop: "marketplace",
  boss: "boss",
  ask: "citizen",
  draw: "citizen",
  food: "citizen",
  post: "citizen",
  recommendation: "citizen",
  roles: "citizen",
  ticket: "citizen",
  weather: "citizen",
};
const DEFAULT_BUCKET = "general";

// 指令名稱 -> 所屬資料夾（首次呼叫時掃描一次後快取）
let folderMap: Record<string, string> | null = null;
function getFolderMap() {
  if (folderMap) return folderMap;
  const map: Record<string, string> = {};
  const folders = fs
    .readdirSync(COMMANDS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  for (const folder of folders) {
    const dir = path.join(COMMANDS_ROOT, folder);
    for (const file of fs.readdirSync(dir).filter(isModuleFile)) {
      try {
        const mod = loadModule(path.join(dir, file));
        if (mod?.data?.name) map[mod.data.name] = folder;
      } catch {
        /* 載入失敗的指令略過，不影響頻道判斷 */
      }
    }
  }
  folderMap = map;
  return map;
}

function isAdminCommand(commandObject: GuardedCommand | null | undefined) {
  const bit = PermissionFlagsBits.Administrator;
  const dmp = commandObject?.data?.default_member_permissions;
  if (dmp != null) {
    try {
      if ((BigInt(dmp) & bit) === bit) return true;
    } catch {
      /* noop */
    }
  }
  return (commandObject?.userPermissions || []).some(
    (p) => p === "Administrator" || p === bit,
  );
}

// 回傳該指令允許使用的頻道清單；null = 不限制（豁免）。
// 豁免條件：標記 ephemeral 的私人指令、管理員 / 開發者指令。
//
// 指令可在 module 上覆寫 `channelBuckets: ["general", "mining", …]`，
// 同時收進多個 bucket 對應的所有頻道（用於跨領域的查看類指令）。
function allowedChannelsFor(
  commandObject: GuardedCommand | null | undefined,
  restrictions: Record<string, string[] | undefined> | null | undefined,
) {
  if (!commandObject?.data?.name || !restrictions) return null;
  if (commandObject.ephemeral === true) return null;
  if (commandObject.skipChannelGuard === true) return null;
  if (commandObject.devOnly || isAdminCommand(commandObject)) return null;

  const explicit = commandObject.channelBuckets;
  if (Array.isArray(explicit) && explicit.length) {
    const channels = explicit.flatMap((b) => restrictions[b] || []);
    return channels.length ? channels : null;
  }

  const folder = getFolderMap()[commandObject.data.name];
  const bucket = FOLDER_BUCKET[folder] || DEFAULT_BUCKET;
  const channels = restrictions[bucket];
  return Array.isArray(channels) && channels.length ? channels : null;
}

export { allowedChannelsFor, isAdminCommand };