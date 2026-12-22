// Persistent store for dynamic voice channel ownership.
// Survives redeploys via the data volume so we can reconcile orphan empty
// channels and keep owner permissions consistent after restarts.

import fs = require("fs");
import { getDataFile } from "./dataPaths";
import "colors";

const STORE_FILE = getDataFile("dynamic-voice-channels.json");

export interface DynamicChannelInfo {
  ownerId: string;
  guildId: string;
  parentId: string | null;
  createdAt: number;
  /** 啟動時 reconcile 認養的孤兒頻道（原本的建立者紀錄已經遺失） */
  adopted?: boolean;
}

// In-memory state. Loaded once on first access.
let cache: Map<string, DynamicChannelInfo> | null = null;

function load() {
  if (cache) return cache;
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
      cache = new Map<string, DynamicChannelInfo>(
        Object.entries(raw.channels || {}) as [string, DynamicChannelInfo][],
      );
      return cache;
    }
  } catch (error) {
    console.log(`[ERROR] 讀取 dynamic-voice-channels.json 失敗：${error}`.red);
  }
  cache = new Map<string, DynamicChannelInfo>();
  return cache;
}

function persist() {
  try {
    const data = { channels: Object.fromEntries(load()) };
    fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2));
  } catch (error) {
    console.log(`[ERROR] 寫入 dynamic-voice-channels.json 失敗：${error}`.red);
  }
}

function get(channelId: string) {
  return load().get(channelId);
}

function has(channelId: string) {
  return load().has(channelId);
}

function set(channelId: string, info: DynamicChannelInfo) {
  load().set(channelId, info);
  persist();
}

function remove(channelId: string) {
  const removed = load().delete(channelId);
  if (removed) persist();
  return removed;
}

function entries() {
  return load().entries();
}

export { get, has, set, remove, entries };