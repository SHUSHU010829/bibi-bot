import { questSystem } from "../../config";
import * as eventEngine from "../event/eventEngine";
import { isTownLive } from "../town/access";

/**
 * 任務定義：config/quests.json 的 daily / weekly 條目，或 eventEngine 產生的限時任務。
 * 只有部分任務用得到的欄位一律 optional（例：早安任務才有 morning*）。
 */
export interface QuestDef {
  id: string;
  name: string;
  description: string;
  reward: number;
  target: number;
  period?: string;
  rewardItems?: Record<string, number>;
  morningChannelId?: string;
  morningStartHour?: number;
  morningEndHour?: number;
  spawnChance?: number;
  /** 要開著哪個伺服器功能才做得到；沒填＝都做得到 */
  module?: string;
  condition?: { type: string; ore?: string; fish?: string };
  eventId?: string;
  eventName?: string;
}

// 開放逼逼鎮後，日常與週常改由鎮上任務接手；限時活動任務照舊
export const dailyQuests = (): QuestDef[] => (isTownLive() ? [] : questSystem?.daily || []);
export const weeklyQuests = (): QuestDef[] => (isTownLive() ? [] : questSystem?.weekly || []);
// 限時活動限定任務（Phase S5）：僅取生效中活動，period 已標成 `evt-<id>`。
export const eventQuests = (): QuestDef[] => eventEngine.getEventQuests();

export const allQuests = (): QuestDef[] => [
  ...dailyQuests().map((q) => ({ ...q, period: "daily" })),
  ...weeklyQuests().map((q) => ({ ...q, period: "weekly" })),
  ...eventQuests(),
];

export const getQuestById = (id: string): QuestDef | null => {
  for (const q of dailyQuests()) {
    if (q.id === id) return { ...q, period: "daily" };
  }
  for (const q of weeklyQuests()) {
    if (q.id === id) return { ...q, period: "weekly" };
  }
  const ev = eventEngine.getEventQuestById(id);
  if (ev) return ev; // 已帶 period: `evt-<id>`
  return null;
};

export const isEnabled = (): boolean => questSystem?.enabled !== false;
