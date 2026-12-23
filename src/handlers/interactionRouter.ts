// interactionCreate 的 handler 派發表。
//
// 原本每一次互動（含每一次斜線指令、每一次 autocomplete）都要依序跑過
// src/events/interactionCreate/ 底下的每一支 handler，由各自的
// `if (!interaction.isButton()) return;` + customId 前綴比對自己跳出。
// 這裡改成先建一張「customId 前綴 → handler」的表，只叫得動的那幾支。
//
// 安全性設計（漏接按鈕是這個重構唯一的風險）：
//   1. handler 沒宣告 customIdPrefixes 的話一律歸到 always，每次元件互動照跑
//      —— 也就是「沒標註」退化成現狀，不會變成沒反應的按鈕。
//   2. 比對只會「少跑」不會「多跑」：前綴命中的 handler 本來就會被呼叫，
//      所以路由不可能讓某支 handler 收到它原本不會收到的互動。
//   3. 候選清單維持原本的檔名字母順序，handler 之間的執行先後不變。

import type { Client, Interaction } from "discord.js";

/**
 * interactionCreate handler。`customIdPrefixes` 是這支 handler 會處理的
 * customId 前綴；宣告的來源一律是 handler 自己 gate 用的那份常數，不要另抄一份。
 */
export interface InteractionHandler {
  (client: Client, interaction: Interaction): unknown;
  customIdPrefixes?: readonly string[];
}

export interface RouteEntry {
  file: string;
  fn: InteractionHandler;
}

interface Route extends RouteEntry {
  /** 原本的檔名順序；候選清單用它還原執行順序。 */
  index: number;
}

export class InteractionRouter {
  private readonly always: Route[] = [];
  private readonly byPrefix = new Map<string, Route[]>();
  /** byPrefix 裡出現過的前綴長度，由長到短；比對時只需查這幾個切片。 */
  private readonly prefixLengths: number[];
  private readonly routed: Route[] = [];

  constructor(entries: readonly RouteEntry[]) {
    const lengths = new Set<number>();
    entries.forEach(({ file, fn }, index) => {
      const route: Route = { index, file, fn };
      const prefixes = fn.customIdPrefixes;
      if (!prefixes?.length) {
        this.always.push(route);
        return;
      }
      this.routed.push(route);
      for (const prefix of prefixes) {
        lengths.add(prefix.length);
        const bucket = this.byPrefix.get(prefix);
        if (bucket) bucket.push(route);
        else this.byPrefix.set(prefix, [route]);
      }
    });
    this.prefixLengths = [...lengths].sort((a, b) => b - a);
  }

  /** 這個 customId 要跑哪幾支 handler（照原本的檔名順序）。 */
  matchedRoutes(customId: string | null | undefined): RouteEntry[] {
    const matched = new Map<number, Route>();
    for (const route of this.always) matched.set(route.index, route);

    if (customId) {
      for (const len of this.prefixLengths) {
        if (len > customId.length) continue;
        const bucket = this.byPrefix.get(customId.slice(0, len));
        if (!bucket) continue;
        for (const route of bucket) matched.set(route.index, route);
      }
    }

    return [...matched.values()].sort((a, b) => a.index - b.index);
  }

  /** 診斷與測試用：命中的檔名。 */
  matchedFiles(customId: string | null | undefined): string[] {
    return this.matchedRoutes(customId).map((route) => route.file);
  }

  get stats() {
    return {
      total: this.always.length + this.routed.length,
      routed: this.routed.length,
      always: this.always.length,
      prefixes: this.byPrefix.size,
    };
  }
}

/**
 * 只有元件互動（按鈕 / 選單 / Modal）才有 customId，也才需要派發。
 * interactionCreate/ 底下每一支 handler 的第一件事都是檢查這幾種型別，
 * 所以斜線指令與 autocomplete 直接整個資料夾跳過。
 */
export function hasCustomId(
  interaction: Interaction,
): interaction is Interaction & { customId: string } {
  return interaction.isMessageComponent() || interaction.isModalSubmit();
}
