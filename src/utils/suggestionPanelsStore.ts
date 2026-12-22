// 共用的建議面板資料存取層：優先使用 MongoDB（在 Zeabur 上能跨重新部署持久），
// 若 Mongo 未連線則 fallback 到 src/data/suggestion-panels.json（僅作為開發環境或第一次
// 部署的種子；在 Zeabur 上對檔案的寫入不會在重啟後保留）。
import fs = require("fs");
import path = require("path");
import { getDataFile } from "./dataPaths";
import "colors";
import type { Client } from "discord.js";
import type { SuggestionPanelsDoc } from "../types/db";

const PANELS_FILE = getDataFile("suggestion-panels.json");
const DOC_ID = "suggestionPanels";

type PanelsData = Omit<SuggestionPanelsDoc, "_id">;

const EMPTY: PanelsData = { panels: {}, pendingDeletions: {} };

function loadFromFile(): PanelsData {
  try {
    if (fs.existsSync(PANELS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PANELS_FILE, "utf8"));
      return {
        panels: parsed.panels || {},
        pendingDeletions: parsed.pendingDeletions || {},
      };
    }
  } catch (error) {
    console.log(`[ERROR] 讀取 suggestion-panels.json 失敗：${error}`.red);
  }
  return { ...EMPTY };
}

function saveToFile(data: PanelsData) {
  try {
    const dir = path.dirname(PANELS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(PANELS_FILE, JSON.stringify(data, null, 2));
  } catch (error) {
    console.log(`[ERROR] 寫入 suggestion-panels.json 失敗：${error}`.red);
  }
}

function stripId(doc: SuggestionPanelsDoc): PanelsData {
  const { _id, ...rest } = doc;
  return {
    panels: rest.panels || {},
    pendingDeletions: rest.pendingDeletions || {},
  };
}

async function loadPanels(client: Client): Promise<PanelsData> {
  const collection = client?.suggestionPanelsCollection;
  if (!collection) {
    console.log(
      `[WARNING] suggestionPanelsCollection 未連線，改用本地檔案（資料不會持久）`
        .yellow,
    );
    return loadFromFile();
  }

  const doc = await collection.findOne({ _id: DOC_ID });
  if (doc) {
    return stripId(doc);
  }

  const seed = loadFromFile();
  await collection.insertOne({ _id: DOC_ID, ...seed });
  console.log(
    `[DATA] 已將 suggestion-panels.json 內容初始化到 MongoDB SuggestionPanels 集合`
      .cyan,
  );
  return seed;
}

async function savePanels(client: Client, data: Partial<PanelsData>) {
  const payload = {
    panels: data.panels || {},
    pendingDeletions: data.pendingDeletions || {},
  };

  const collection = client?.suggestionPanelsCollection;
  if (collection) {
    await collection.updateOne(
      { _id: DOC_ID },
      { $set: payload },
      { upsert: true },
    );
    return;
  }

  console.log(
    `[WARNING] suggestionPanelsCollection 未連線，寫入本地檔案（Zeabur 上重啟後會消失）`
      .yellow,
  );
  saveToFile(payload);
}

export { loadPanels, savePanels };