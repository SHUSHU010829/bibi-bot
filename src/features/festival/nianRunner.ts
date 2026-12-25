import type { Client } from "discord.js";
import { festival } from "../../config";
import { errMessage } from "../../utils/errorInfo";
import logger = require("../../utils/logger");
import { claimOnce, isClaimed } from "./claim";
import * as clock from "./clock";
import { sortEligible } from "./eligibility";
import * as rules from "./nianRules";
import * as service from "./nianService";
import * as view from "./nianView";
import { grantReward } from "./rewards";
import { announce } from "./ui";

const cfg = festival.nian;

/** 有人一直查不到資格時，重試約一小時（每分鐘一輪）就不再等，先公布結局 */
const MAX_RETRY_ROUNDS = 60;
const retryRounds = new Map<string, number>();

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
  const summary = await service.summarize(client, guildId);
  if (summary.nights.length === 0) return;
  const { eligible, ineligible, unknown } = await sortEligible(client, guildId, summary.guardians);

  const coins = summary.shares * cfg.rewards.coinsPerShare;
  // 每個人各自去重：發到一半重啟，下一輪會從沒發到的人接著發
  // 稱號不能轉手，守滿就給；寶箱才看領獎資格
  const grants = [
    ...summary.guardians.map((userId) => ({ phase: `title:${userId}`, userId, coins: 0, titleId: cfg.rewards.titleId })),
    ...eligible.map((userId) => ({ phase: `reward:${userId}`, userId, coins, titleId: null })),
  ];
  for (const { phase, ...grant } of grants) {
    if (!(await claimOnce(client, season, phase))) continue;
    try {
      await grantReward(client, { guildId, festivalId: season, ...grant });
    } catch (e) {
      logger.error(`[FESTIVAL] 年獸獎勵發放失敗 ${phase} coins=${grant.coins}：${errMessage(e)}`);
    }
  }
  if (unknown.length > 0) {
    // 全部都查不到是連線問題，不計入次數，等恢復再發
    const rounds = (retryRounds.get(season) ?? 0) + (eligible.length + ineligible.length > 0 ? 1 : 0);
    retryRounds.set(season, rounds);
    if (rounds < MAX_RETRY_ROUNDS) return;
    logger.error(`[FESTIVAL] 年獸獎勵略過查不到資格的人：${unknown.join("、")}`);
  }
  retryRounds.delete(season);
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
