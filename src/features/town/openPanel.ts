// /鎮 首頁要的資料一次備齊。指令、面板按鈕和鎮口怪事的「進鎮逛逛」共用。
import type { Client, ContainerBuilder } from "discord.js";
import { partnerLines } from "../invite/partners";
import * as apService from "./apService";
import * as comeback from "./comeback/comebackService";
import { INVITE_ENTRY, progressEntry } from "./comeback/comebackView";
import { hasRecruiting } from "./expedition/expeditionService";
import { buildPanel } from "./panelView";
import { openTrip } from "./sortie/sortieService";
import { unlocks } from "./unlocks";

export async function openPanel(client: Client, actor: apService.TownActor, notice?: string): Promise<ContainerBuilder> {
  const { userId, guildId } = actor;
  // 先發歸鎮禮，面板上的補給數量才會是最新的
  const { status: back, gifts } = await comeback.sync(client, userId, guildId);
  const [status, trip, unlock, eligible, partners] = await Promise.all([
    apService.getStatus(client, actor),
    openTrip(client, actor),
    unlocks(client, userId, guildId),
    back ? false : comeback.isEligible(client, userId, guildId),
    partnerLines(client, userId, guildId),
  ]);
  const recruiting = unlock.expedition && (await hasRecruiting(client, guildId, userId));
  return buildPanel(userId, status, {
    notice: [notice, ...gifts].filter(Boolean).join("\n") || undefined,
    hasOpenTrip: !!trip,
    recruiting,
    unlock,
    partners,
    comeback: back ? progressEntry(back) : eligible ? INVITE_ENTRY : undefined,
  });
}
