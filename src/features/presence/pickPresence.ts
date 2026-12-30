import { ActivityType } from "discord.js";
import type { ActivityOptions } from "discord.js";
import { presence } from "../../config";

/** 目前時段的文字；最早的時段之前（凌晨）算前一天最後一個時段。 */
export function textsForHour(hour: number): string[] {
  const { slots } = presence;
  const slot = slots.findLast((s) => s.fromHour <= hour) ?? slots[slots.length - 1];
  return slot.texts;
}

/** 從目前時段抽一個跟上一個不同的狀態；直播連結也在籤筒裡，保留 Twitch 曝光。 */
export function pickPresence(
  hour: number,
  previous: string | null,
  random: () => number = Math.random,
): ActivityOptions & { name: string } {
  const { stream } = presence;
  const pool = [...textsForHour(hour), stream.name].filter((name) => name !== previous);
  const name = pool[Math.floor(random() * pool.length)];
  return name === stream.name
    ? { name, type: ActivityType.Streaming, url: stream.url }
    : { name, type: ActivityType.Custom };
}
