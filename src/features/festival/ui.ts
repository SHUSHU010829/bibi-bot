import {
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
  type Client,
  type Message,
  type SendableChannels,
} from "discord.js";
import { coinSystem, festival } from "../../config";
import { errMessage } from "../../utils/errorInfo";
import logger = require("../../utils/logger");
import * as clock from "./clock";

export const COLOR = 0xd63031;
export const OK_COLOR = 0x57f287;
export const ERROR_COLOR = 0xed4245;

export const text = (content: string) => new TextDisplayBuilder().setContent(content);
export const divider = () => new SeparatorBuilder();

// 撥過時鐘時，Discord 的時間戳要換回真實時間，倒數才會對
const realSec = (ms: number) => Math.floor((ms - clock.now() + Date.now()) / 1000);
export const relTime = (ms: number) => `<t:${realSec(ms)}:R>`;
export const absTime = (ms: number) => `<t:${realSec(ms)}:f>`;

/** 失敗訊息固定三段：出了什麼事、差多少、怎麼辦 */
export function errorContainer(title: string, detail: string, hint: string): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(ERROR_COLOR)
    .addTextDisplayComponents(text(`### ❌ ${title}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`${detail}\n-# ${hint}`));
}

export const disabledContainer = () =>
  errorContainer("活動沒有開放", "節日活動目前關閉。", "開放時會另外公告。");

export const eligibilityText = `加入伺服器滿 ${coinSystem.eligibility.minServerTenureDays} 天、等級 ${festival.eligibility.minLevel} 以上`;

export const v2 = (...components: ContainerBuilder[]) => ({
  components,
  flags: MessageFlags.IsComponentsV2 as const,
  allowedMentions: { parse: [] as never[] },
});

export const v2Ephemeral = (...components: ContainerBuilder[]) => ({
  components,
  flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  allowedMentions: { parse: [] as never[] },
});

export async function announceChannel(client: Client): Promise<SendableChannels | null> {
  const channel = await client.channels.fetch(festival.announceChannelId).catch(() => null);
  return channel?.isSendable() ? channel : null;
}

/** 發到活動公告頻道。試玩時不 tag 身分組 */
export async function announce(
  client: Client,
  container: ContainerBuilder,
  { ping = false }: { ping?: boolean } = {},
): Promise<Message | null> {
  const channel = await announceChannel(client);
  if (!channel) {
    logger.warn("[FESTIVAL] 找不到公告頻道，略過公告");
    return null;
  }
  const roleId = ping && !clock.isSimulated() ? festival.announceRoleId : "";
  if (roleId) container.addTextDisplayComponents(text(`<@&${roleId}>`));
  if (clock.isSimulated()) container.addTextDisplayComponents(text("-# 🧪 試玩模式：不發獎勵"));
  return channel
    .send({ ...v2(container), allowedMentions: { parse: [], roles: roleId ? [roleId] : [] } })
    .catch((e: unknown) => {
      logger.warn(`[FESTIVAL] 公告發送失敗：${errMessage(e)}`);
      return null;
    });
}
