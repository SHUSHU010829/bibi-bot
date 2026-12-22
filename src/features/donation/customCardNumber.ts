// 贊助限定卡面（donor）的自訂卡號共用邏輯：權限判定、驗證、寫入。
// 供 /卡號 指令與背包彈窗共用，確保規則一致。

import { donation } from "../../config";
import type { Client } from "discord.js";

export const MAX_LEN = 20;
// 允許英文、數字與空白（讓使用者自訂分段，如「ABCD 1234」）。
const VALID_RE = /^[A-Za-z0-9 ]{1,20}$/;
export const DONOR_THEME_ITEM_ID = donation?.themes?.donor || "theme_donor";

// 背包按鈕 / 彈窗 customId（集中於此，避免多檔各寫一份而漂移）
export const CARDNO_OPEN_ID = "shop_cardno_open";
export const CARDNO_MODAL_ID = "shop_cardno_modal";

// 顯示用分組：使用者若已自行以空白分段就尊重原樣，否則每 4 字一組（與卡面顯示一致）。
export function groupBy4(s: string) {
  const str = String(s || "");
  if (str.includes(" ")) return str;
  return str.match(/.{1,4}/g)?.join(" ") || str;
}

// 是否擁有贊助限定卡面（永久 perk）。
export async function ownsDonorCard(client: Client, userId: string, guildId: string) {
  if (!client.userInventoryCollection) return false;
  const item = await client.userInventoryCollection
    .findOne({
      userId,
      guildId,
      type: "wallet_theme",
      itemId: DONOR_THEME_ITEM_ID,
    })
    .catch(() => null);
  return !!item;
}

// 驗證並正規化（不寫 DB）。回傳 { ok:true, value } 或 { ok:false, reason }。
export function normalize(raw: string) {
  // 收斂頭尾與連續空白為單一空白，避免顯示破版。
  const s = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!VALID_RE.test(s)) {
    return {
      ok: false as const,
      reason:
        s.length > MAX_LEN
          ? `最多 ${MAX_LEN} 字（目前 ${s.length} 字）`
          : "只能使用英文（A–Z）、數字（0–9）與空白，不能有其他符號",
    };
  }
  return { ok: true as const, value: s.toUpperCase() };
}

// 設定（含權限判定 + 驗證 + 寫入）。raw 為空字串/空白 → 清除。
// 回傳：{ ok:true, value } / { ok:true, cleared:true } / { ok:false, error }。
// error === "locked" 代表非贊助者。
export async function setCustomCardNumber(
  client: Client,
  { userId, guildId, raw }: { userId: string; guildId: string; raw: string | null },
) {
  if (!client.userLevelsCollection) {
    return { ok: false as const, error: "系統尚未就緒，請稍後再試" };
  }
  if (!(await ownsDonorCard(client, userId, guildId))) {
    return { ok: false as const, error: "locked" };
  }

  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    await client.userLevelsCollection.updateOne(
      { userId, guildId },
      { $set: { customCardNumber: null, updatedAt: new Date() } },
      { upsert: true },
    );
    return { ok: true as const, cleared: true as const };
  }

  const norm = normalize(trimmed);
  if (!norm.ok) return { ok: false as const, error: norm.reason };

  await client.userLevelsCollection.updateOne(
    { userId, guildId },
    { $set: { customCardNumber: norm.value, updatedAt: new Date() } },
    { upsert: true },
  );
  return { ok: true as const, cleared: false as const, value: norm.value };
}
