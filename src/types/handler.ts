// 事件 handler 的契約。src/events/<eventName>/ 底下每個檔案 export 一個函式，
// 由 handlers/eventHandler.js 掃目錄後逐一 await。
//
// ⚠️ 轉成 .ts 時一律用 `export =`，不可用 `export default`：
//    loader 判斷的是 typeof === "function"，而 export default 會編成
//    { __esModule: true, default: fn }。src/utils/loadModule.js 雖然已經做了
//    相容處理，慣例仍是 export =（見 docs/TYPESCRIPT_MIGRATION_PLAN.md §4.5）。

import type { Client, ClientEvents, Interaction } from "discord.js";

/** 任一 discord.js 事件的 handler，參數型別跟著事件走 */
export type EventHandler<K extends keyof ClientEvents> = (
  client: Client,
  ...args: ClientEvents[K]
) => unknown | Promise<unknown>;

/** interactionCreate 底下的 handler（按鈕 / select / modal 各自比對 customId 前綴） */
export type InteractionHandler = (
  client: Client,
  interaction: Interaction,
) => unknown | Promise<unknown>;

/** ready 底下的排程註冊器 */
export type ReadyHandler = (client: Client) => unknown | Promise<unknown>;

/**
 * 原訊息 component 的 JSON 形狀，用來就地改／濾掉某顆按鈕後原樣送回。
 * discord.js 的 API 型別是逐種元件的聯集，走訪巢狀結構時用這個寬鬆型別比較實際。
 */
export type MessageComponentNode = {
  type?: number;
  custom_id?: string;
  label?: string;
  style?: number;
  components?: MessageComponentNode[];
  accessory?: MessageComponentNode;
};
