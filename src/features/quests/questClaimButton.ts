// /逼幣任務 介面下方「領錢」按鈕。
//
// 點擊後補領所有「待入帳」的任務獎勵。
// customId = questclaim_<userId>，僅本人可操作（見 handleQuestClaimButton.js）。

import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

export const CUSTOM_ID_PREFIX = "questclaim";

export function buildCustomId(userId: string): string {
  return `${CUSTOM_ID_PREFIX}_${userId}`;
}

// 解析 questclaim_<userId>。userId 為純數字 Discord ID。
export function parseCustomId(
  customId: string | null | undefined,
): { userId: string } | null {
  if (typeof customId !== "string") return null;
  if (!customId.startsWith(`${CUSTOM_ID_PREFIX}_`)) return null;
  const userId = customId.slice(CUSTOM_ID_PREFIX.length + 1);
  if (!userId) return null;
  return { userId };
}

export interface ClaimButtonOpts {
  userId: string;
  hasReady: boolean;
}

// 產生「一鍵領取」按鈕。hasReady 時亮綠燈強調，否則灰色。
export function buildButton({ userId, hasReady }: ClaimButtonOpts): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(buildCustomId(userId))
    .setLabel("一鍵領取")
    .setEmoji("🪙")
    .setStyle(hasReady ? ButtonStyle.Success : ButtonStyle.Secondary);
}

// 單獨成列（如需與其他按鈕同列，直接用 buildButton）。
export function buildButtonRow({
  userId,
  hasReady,
}: ClaimButtonOpts): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    buildButton({ userId, hasReady }),
  );
}
