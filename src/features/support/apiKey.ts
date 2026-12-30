// 客服用的 Claude API 金鑰。主伺服器用 ANTHROPIC_API_KEY（和推薦分類同一把）；
// 其他伺服器要自備，沒填就沒有客服，絕不會用到主伺服器的金鑰。
import crypto from "node:crypto";
import axios from "axios";
import type { Client } from "discord.js";

import { isHomeGuild, isServedGuild } from "../guildSettings/service";
import type { SupportKeyDoc } from "../../types/db";
import { errMessage } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const KEY_FORMAT = /^sk-ant-[\w-]{20,300}$/;
const keys = new Map<string, { key: string; hint: string }>();

const secret = () => {
  const value = process.env.SUPPORT_KEY_SECRET;
  return value ? crypto.createHash("sha256").update(value).digest() : null;
};

export function encryptKey(plain: string, guildId: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secret()!, iv);
  // 綁定伺服器 ID：密文搬到另一個伺服器的紀錄底下就解不開
  cipher.setAAD(Buffer.from(guildId));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function decryptKey(encrypted: string, guildId: string): string {
  const raw = Buffer.from(encrypted, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", secret()!, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(guildId));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

export async function loadSupportKeys(client: Client) {
  keys.clear();
  if (!secret()) return;
  for (const doc of await client.supportKeysCollection.find({}).toArray()) {
    try {
      keys.set(doc.guildId, { key: decryptKey(doc.encrypted, doc.guildId), hint: doc.hint });
    } catch (err) {
      logger.warn(`[Support] 伺服器 ${doc.guildId} 的金鑰解不開，需要重新填寫：${errMessage(err)}`);
    }
  }
}

export const supportApiKey = (guildId: string | null): string | null =>
  (isHomeGuild(guildId) ? process.env.ANTHROPIC_API_KEY : keys.get(guildId ?? "")?.key) || null;

/** 主伺服器沒有金鑰時仍可用關鍵字回答；其他伺服器要有自己的金鑰才開放。 */
export const isSupportOpen = (guildId: string | null): boolean =>
  isServedGuild(guildId) && (isHomeGuild(guildId) || !!supportApiKey(guildId));

/** 設定頁用；永遠不回傳金鑰本身。主伺服器不需要填，回 null。 */
export const describeSupportKey = (guildId: string) =>
  isHomeGuild(guildId) ? null : { hint: keys.get(guildId)?.hint ?? null, available: !!secret() };

type Verify = (key: string) => Promise<"ok" | "rejected" | "unknown">;

// 列模型清單不產生費用，只用來確認金鑰有效
const verifyKey: Verify = async (key) => {
  try {
    await axios.get("https://api.anthropic.com/v1/models?limit=1", {
      timeout: 10_000,
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
    });
    return "ok";
  } catch (err) {
    const status = (err as { response?: { status?: number } }).response?.status;
    return status === 401 || status === 403 ? "rejected" : "unknown";
  }
};

export type SetKeyResult = { ok: true; hint: string | null } | { ok: false; error: string };

export async function setSupportKey(
  client: Client,
  guildId: string,
  input: unknown,
  updatedBy: string,
  verify: Verify = verifyKey,
): Promise<SetKeyResult> {
  if (isHomeGuild(guildId)) return { ok: false, error: "主伺服器不需要填金鑰。" };
  if (input === null) {
    await client.supportKeysCollection.deleteOne({ guildId });
    keys.delete(guildId);
    return { ok: true, hint: null };
  }
  if (!secret()) return { ok: false, error: "機器人還沒開放填金鑰，請聯絡機器人開發者。" };
  const key = typeof input === "string" ? input.trim() : "";
  if (!KEY_FORMAT.test(key)) {
    return { ok: false, error: "金鑰格式不對，應該是 sk-ant- 開頭的一長串文字，請從 Claude Console 重新複製。" };
  }
  const verdict = await verify(key);
  if (verdict === "rejected") return { ok: false, error: "Claude 不接受這把金鑰，請確認沒有被停用或複製不完整。" };
  if (verdict === "unknown") return { ok: false, error: "目前連不到 Claude，無法確認金鑰，請稍後再試。" };

  const doc: Omit<SupportKeyDoc, "_id"> = {
    guildId,
    encrypted: encryptKey(key, guildId),
    hint: key.slice(-4),
    updatedBy,
    updatedAt: new Date(),
  };
  await client.supportKeysCollection.updateOne({ guildId }, { $set: doc }, { upsert: true });
  keys.set(guildId, { key, hint: doc.hint });
  return { ok: true, hint: doc.hint };
}
