// 拉霸 Jackpot Pool 里程碑播報：彩池跨閾值時即時播報。

import {
  ContainerBuilder,
  MessageFlags,
  TextDisplayBuilder,
  type Client,
  type SendableChannels,
} from "discord.js";
import type { WithId } from "mongodb";

import { casino } from "../../../config";
import type { JackpotPoolDoc } from "../../../types/db/casino";
import { guildChannelId } from "../../../features/guildSettings/service";
import logger = require("../../../utils/logger");

/** 一個里程碑的文案模板；threshold 以下用前一個模板 */
interface MilestoneTemplate {
  threshold: number;
  accentColor: number;
  build: (pool: number) => string;
}

const MILESTONE_TEMPLATES: MilestoneTemplate[] = [
  {
    threshold: 10000,
    accentColor: 0x3d6f6a,
    build: (pool: number) =>
      `# 🎰 拉霸 Jackpot 突破 10,000\n` +
      `當前彩池:**${pool.toLocaleString()}** credits\n\n` +
      `想搏一搏?指令:\`/賭場 拉霸\``,
  },
  {
    threshold: 25000,
    accentColor: 0xd94c2a,
    build: (pool: number) =>
      `# 🎰 拉霸 Jackpot 達 25,000\n` +
      `當前彩池:**${pool.toLocaleString()}** credits\n` +
      `中七七七即可獨得整池!\n\n` +
      `指令:\`/賭場 拉霸\``,
  },
  {
    threshold: 50000,
    accentColor: 0xc9302c,
    build: (pool: number) =>
      `# 🎰 拉霸 Jackpot 達 50,000\n` +
      `當前彩池:**${pool.toLocaleString()}** credits\n` +
      `中七七七即可獨得整池!\n\n` +
      `指令:\`/賭場 拉霸\``,
  },
  {
    threshold: 100000,
    accentColor: 0xd4a437,
    build: (pool: number) =>
      `# 🎰 拉霸 Jackpot 突破 100,000!\n` +
      `當前彩池:**${pool.toLocaleString()}** credits\n` +
      `史詩級爆池在即!\n\n` +
      `指令:\`/賭場 拉霸\``,
  },
];

function getCfg() {
  return casino?.slot?.jackpotPool || {};
}

// 檢查指定 guild 的拉霸 jackpot pool 是否跨過里程碑,跨了就廣播。
export async function checkAndAnnouncePoolMilestones(
  client: Client,
  guildId: string
): Promise<void> {
  if (!client.jackpotPoolCollection) return;

  const cfg = getCfg();
  const milestones = Array.isArray(cfg.poolMilestones) ? cfg.poolMilestones : [];
  if (milestones.length === 0) return;

  const doc = await client.jackpotPoolCollection.findOne({
    guildId,
    game: "slot",
  });
  if (!doc) return;

  const announced = new Set(doc.announcedMilestones || []);
  let toAnnounce: number | null = null;
  for (const m of milestones) {
    if ((doc.amount || 0) >= m && !announced.has(m)) {
      toAnnounce = m;
    }
  }
  if (toAnnounce === null) return;

  // atomic claim:race condition 防護
  const updated = await client.jackpotPoolCollection.findOneAndUpdate(
    {
      guildId,
      game: "slot",
      announcedMilestones: { $ne: toAnnounce },
    },
    { $addToSet: { announcedMilestones: toAnnounce } },
    { returnDocument: "after" }
  );

  if (!updated || !updated.announcedMilestones?.includes(toAnnounce)) return;
  if ((doc.announcedMilestones || []).includes(toAnnounce)) return;

  await announcePoolMilestone(client, updated, toAnnounce);
}

async function announcePoolMilestone(
  client: Client,
  doc: WithId<JackpotPoolDoc>,
  milestone: number
): Promise<void> {
  const channelId = guildChannelId(doc.guildId, "slotJackpot");
  if (!channelId) return;

  // isTextBased() 窄化後含沒有 send() 的 PartialGroupDMChannel，照既有做法另存一份
  const channel = (client.channels.cache.get(channelId) ||
    (await client.channels.fetch(channelId).catch(() => null))) as
    | SendableChannels
    | null;
  if (!channel) {
    logger.error(`[SLOT] 找不到 jackpot 播報頻道 ${channelId}`);
    return;
  }

  const matched = MILESTONE_TEMPLATES.filter((t) => milestone >= t.threshold);
  const tpl =
    matched.length > 0 ? matched[matched.length - 1] : MILESTONE_TEMPLATES[0];

  const content = tpl.build(doc.amount || 0);

  const container = new ContainerBuilder()
    .setAccentColor(tpl.accentColor)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));

  try {
    await channel.send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
    logger.info(
      `[SLOT] 廣播 jackpot 里程碑 ${milestone}(實際彩池 ${doc.amount})`);
  } catch (err) {
    logger.error(`廣播拉霸里程碑失敗:${err}`);
  }
}

