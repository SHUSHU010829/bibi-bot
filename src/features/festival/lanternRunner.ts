import { DateTime } from "luxon";
import type { Client } from "discord.js";
import { festival } from "../../config";
import type { LanternRiddleDoc } from "../../types/db";
import { errMessage } from "../../utils/errorInfo";
import logger = require("../../utils/logger");
import { claimOnce, isClaimed } from "./claim";
import * as clock from "./clock";
import * as rules from "./lanternRules";
import * as service from "./lanternService";
import * as view from "./lanternView";
import { grantReward } from "./rewards";
import { announce, announceChannel, v2 } from "./ui";

const cfg = festival.lantern;

/** 把新燈謎貼到公告頻道，並記住訊息，公布答案時直接改那一則 */
export async function publish(client: Client, lantern: LanternRiddleDoc): Promise<void> {
  const message = await announce(client, view.lanternMessage(lantern));
  if (message) await service.setMessage(client, lantern, message.id);
}

export async function refreshMessage(client: Client, lantern: LanternRiddleDoc): Promise<void> {
  if (!lantern.messageId) return;
  const channel = await announceChannel(client);
  if (!channel || !("messages" in channel)) return;
  try {
    const message = await channel.messages.fetch(lantern.messageId);
    await message.edit(v2(view.lanternMessage(lantern)));
  } catch (e) {
    logger.warn(`[FESTIVAL] 燈謎 ${lantern.no} 的訊息更新失敗：${errMessage(e)}`);
  }
}

async function finish(client: Client, guildId: string): Promise<void> {
  const season = service.season();
  if (await isClaimed(client, season, "finale")) return;
  const lanterns = await service.allLanterns(client, guildId);
  if (lanterns.length === 0) return;
  const ranks = rules.rank(lanterns);
  for (const { userId } of ranks.filter((r) => r.total === ranks[0].total)) {
    if (!(await claimOnce(client, season, `reward:${userId}`))) continue;
    try {
      await grantReward(client, { guildId, userId, coins: 0, titleId: cfg.titleId, festivalId: season });
    } catch (e) {
      logger.error(`[FESTIVAL] 燈謎稱號發放失敗 user=${userId}：${errMessage(e)}`);
    }
  }
  if (await claimOnce(client, season, "finale")) await announce(client, view.finaleAnnouncement(ranks));
}

export async function tick(client: Client, guildId: string): Promise<void> {
  const ms = clock.now();
  if (ms < clock.parseLocal(cfg.openAt) || clock.isPastGrace(clock.parseLocal(cfg.endAt))) return;

  for (const lantern of await service.dueLanterns(client, guildId)) {
    const closed = await service.setStatus(client, lantern, "closed");
    if (closed) await refreshMessage(client, closed);
  }

  if (!rules.isOpenPeriod(ms)) {
    await finish(client, guildId);
    return;
  }
  if (await claimOnce(client, service.season(), "open")) {
    await announce(client, view.openAnnouncement(), { ping: true });
  }
  const { hour } = DateTime.fromMillis(ms, { zone: festival.timezone });
  if (rules.canHang(ms) && hour >= cfg.systemFromHour) {
    if ((await service.openLanterns(client, guildId)).length < cfg.systemMinOpen) {
      const lantern = await service.hangSystem(client, guildId);
      if (lantern) await publish(client, lantern);
    }
  }
}
