import { reminder as cfg } from "../../config";

export function minutesText(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小時`;
  return `${minutes} 分鐘`;
}

export function repeatLabel(value: string) {
  return (cfg?.repeatChoices || []).find((c) => c.value === value)?.name || "不重複";
}

export function leadLabel(minutes: number) {
  if (!minutes) return "不提前";
  return (cfg?.leadChoices || []).find((c) => c.minutes === minutes)?.name || `提前 ${minutesText(minutes)}`;
}

export function nagLabel(minutes: number, count: number) {
  if (!minutes) return "不追加";
  const base = (cfg?.nagChoices || []).find((c) => c.minutes === minutes)?.name || `每 ${minutesText(minutes)}`;
  return count ? `${base}，最多 ${count} 次` : base;
}

export function snoozeLabel(minutes: number) {
  return (cfg?.snoozeChoices || []).find((c) => c.minutes === minutes)?.name || `${minutesText(minutes)}後`;
}
