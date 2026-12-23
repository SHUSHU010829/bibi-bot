// 背包 / 加成 / 魚袋 分頁切換 + 刷新。
// customId：pStat_<userId>_<tab> 或 pStat_<userId>_refresh_<currentTab>

import { displayNameOf } from "../../utils/memberRoles";
import { MessageFlags } from "discord.js";

import { buildBackpackView } from "../../features/shop/backpackView";
import { buildStatusView } from "../../features/buff/buffView";
import * as foodBag from "../../features/fishing/foodBag";
import * as foodBagView from "../../features/fishing/foodBagView";
import { getOrCreate as getMiningProfile } from "../../features/mining/miningProfile";
import { appendNav, PREFIX } from "../../features/playerStatus/statusNav";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

const refreshBucket = new Map();
const REFRESH_COOLDOWN_MS = 3000;

async function buildTab(client: Client, interaction: ButtonInteraction, tab: string) {
  const ctx = {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: interaction.member,
    displayName:
      displayNameOf(
        interaction.member,
        interaction.user.displayName || interaction.user.username,
      ),
  };

  if (tab === "backpack") {
    return buildBackpackView(client, ctx);
  }
  if (tab === "buff") {
    return buildStatusView(client, ctx);
  }
  if (tab === "food") {
    const profilePre = await getMiningProfile(client, ctx.userId, ctx.guildId);
    const sweepInfo = await foodBag.sweepSpoiled(client, ctx.userId, ctx.guildId, profilePre);
    const profile = sweepInfo.removed > 0
      ? await getMiningProfile(client, ctx.userId, ctx.guildId)
      : profilePre;
    return foodBagView.buildBagView({ userId: ctx.userId, profile, sweepInfo });
  }
  return null;
}

async function handlePlayerStatusTabs(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const { customId } = interaction;
  if (!customId.startsWith(PREFIX)) return;

  const rest = customId.slice(PREFIX.length);
  const firstUnderscore = rest.indexOf("_");
  if (firstUnderscore < 0) return;
  const ownerId = rest.slice(0, firstUnderscore);
  const payload = rest.slice(firstUnderscore + 1);

  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "❌ 這不是你的狀態面板！",
      flags: MessageFlags.Ephemeral,
    });
  }

  let tab;
  if (payload.startsWith("refresh_")) {
    tab = payload.slice("refresh_".length);
    const now = Date.now();
    const last = refreshBucket.get(ownerId) || 0;
    if (now - last < REFRESH_COOLDOWN_MS) {
      return interaction.reply({
        content: `🔄 太快了，等 ${Math.ceil((REFRESH_COOLDOWN_MS - (now - last)) / 1000)} 秒再刷新`,
        flags: MessageFlags.Ephemeral,
      });
    }
    refreshBucket.set(ownerId, now);
  } else {
    tab = payload;
  }

  if (!["backpack", "buff", "food"].includes(tab)) return;

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    const view = await buildTab(client, interaction, tab);
    if (!view) {
      return interaction.followUp({
        content: "🔧 切換失敗，請稍後再試。",
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
    appendNav(view, interaction.user.id, tab);
    await interaction.editReply(view);
  } catch (err) {
    logger.error(`pStat handler (tab=${tab}):\n${err}\n${errStack(err)}`);
    await interaction.followUp({
      content: "🔧 切換失敗，請稍後再試。",
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [PREFIX] as const;

export = Object.assign(handlePlayerStatusTabs, { customIdPrefixes });
