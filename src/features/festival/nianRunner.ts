import type { Client } from "discord.js";
import { festival } from "../../config";
import { errMessage } from "../../utils/errorInfo";
import logger = require("../../utils/logger");
import { claimOnce, isClaimed } from "./claim";
import * as clock from "./clock";
import { filterEligible } from "./eligibility";
import * as rules from "./nianRules";
import * as service from "./nianService";
import * as view from "./nianView";
import { grantReward } from "./rewards";
import { announce } from "./ui";

const cfg = festival.nian;

async function settleDue(client: Client, guildId: string, ms: number): Promise<void> {
  const due = await client.nianNightsCollection
    .find({ guildId, season: service.season(), settled: false })
    .sort({ night: 1 })
    .toArray();
  for (const night of due) {
    if (ms < rules.nightWindow(night.night).endMs) break;
    const settled = await service.settle(client, night);
    if (settled) await announce(client, view.settleAnnouncement(settled.night, settled.result));
  }
}

async function runNight(client: Client, guildId: string, window: rules.NightWindow, ms: number): Promise<void> {
  const season = service.season();
  const doc = await service.ensureNight(client, guildId, window.night);
  if (!doc) return;
  if (await claimOnce(client, season, "open", window.night)) {
    const settled = await service.settledNights(client, guildId);
    const previous = settled.at(-1)?.result ?? null;
    await announce(client, view.openAnnouncement(doc, service.granaryOf(settled), previous), {
      ping: window.night === 1 || rules.isFinalNight(window.night),
    });
  }
  if (ms >= window.bulletinMs && ms < window.lockMs && (await claimOnce(client, season, "bulletin", window.night))) {
    const clues = await service.undrawnClues(client, guildId, window.night);
    if (clues.length) await announce(client, view.bulletinAnnouncement(window.night, clues));
  }
}

async function finish(client: Client, guildId: string): Promise<void> {
  const season = service.season();
  if (await isClaimed(client, season, "finale")) return;
  const reached = await service.summarize(client, guildId);
  if (reached.nights.length === 0) return;
  const summary = { ...reached, guardians: await filterEligible(client, guildId, reached.guardians) };

  const coins = summary.shares * cfg.rewards.coinsPerShare;
  // 每個人各自去重：發到一半重啟，下一輪會從沒發到的人接著發
  for (const userId of summary.guardians) {
    if (!(await claimOnce(client, season, `reward:${userId}`))) continue;
    try {
      await grantReward(client, { guildId, userId, coins, titleId: cfg.rewards.titleId, festivalId: season });
    } catch (e) {
      logger.error(`[FESTIVAL] 年獸獎勵發放失敗 user=${userId} coins=${coins}：${errMessage(e)}`);
    }
  }
  if (!(await claimOnce(client, season, "finale"))) return;
  const message = await announce(client, view.finaleAnnouncement(summary, coins));
  if (message && summary.wins >= cfg.rewards.boardWins) {
    await message.pin().catch((e: unknown) => logger.warn(`[FESTIVAL] 紀念榜置頂失敗：${errMessage(e)}`));
  }
}

export async function tick(client: Client, guildId: string): Promise<void> {
  const ms = clock.now();
  if (ms < clock.parseLocal(cfg.openAt) || clock.isPastGrace(rules.nightWindow(cfg.nights).endMs)) return;
  await settleDue(client, guildId, ms);
  const window = rules.nightAt(ms);
  if (window) await runNight(client, guildId, window, ms);
  else await finish(client, guildId);
}
