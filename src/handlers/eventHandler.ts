import "colors";
import { join } from "path";
import { MessageFlags } from "discord.js";
import type { Client, ClientEvents, Interaction, RepliableInteraction } from "discord.js";
import { buildRedirect, isReplacedComponent } from "../features/town/cutover";

import getAllFiles = require("../utils/getAllFiles");
import loadModule = require("../utils/loadModule");
import * as maintenanceMode from "../utils/maintenanceMode";
import { handlerModule, type ModuleDef } from "../features/guildSettings/catalog";
import { isModuleEnabled } from "../features/guildSettings/service";
import { buildModuleDisabledContainer } from "../features/guildSettings/view";
import logger = require("../utils/logger");
import {
  InteractionRouter,
  hasCustomId,
  type InteractionHandler,
} from "./interactionRouter";

/** 事件發生在哪個伺服器；私訊與沒有伺服器的事件回 null。 */
function eventGuildId(args: unknown[]): string | null {
  for (const arg of args) {
    const source = arg as {
      guildId?: string | null;
      guild?: { id?: string } | null;
      message?: { guildId?: string | null };
    } | null;
    const id = source?.guildId ?? source?.guild?.id ?? source?.message?.guildId;
    if (id) return id;
  }
  return null;
}

/** 這支 handler 在這個伺服器被關掉的話，回傳關掉它的模組。 */
function disabledModule(file: string, guildId: string | null) {
  const mod = handlerModule(file);
  return mod && !isModuleEnabled(guildId, mod.key) ? mod : null;
}

type EventFunction = (client: Client, ...args: unknown[]) => unknown;

/**
 * 把一個資料夾裡的 handler 檔載入成函式清單。
 *
 * 刻意維持「第一次觸發事件時才載入」：有些 handler 用函式內 lazy require 斷循環
 * 依賴，啟動時就全部載入會改變模組載入順序（connectDb 之前），風險遠大於省下的
 * 那幾毫秒。Node 的 require 本身有快取，這裡只是不要每次事件都再跑一遍
 * require + loadModule。
 */
function lazyLoader(eventFiles: readonly string[]) {
  let loaded: { file: string; fn: EventFunction }[] | null = null;
  return () => {
    if (loaded) return loaded;
    loaded = [];
    for (const file of eventFiles) {
      const fn = loadModule(file);
      if (typeof fn === "function") {
        loaded.push({ file, fn: fn as EventFunction });
      } else {
        logger.error(`File ${file} does not export a function`);
      }
    }
    return loaded;
  };
}

async function replyModuleDisabled(interaction: Interaction, mod: ModuleDef) {
  if (!interaction.isRepliable() || interaction.replied || interaction.deferred) return;
  await interaction
    .reply({
      components: [buildModuleDisabledContainer(mod)],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    })
    .catch(() => {});
}

async function runHandler(
  eventName: string,
  file: string,
  fn: EventFunction,
  client: Client,
  args: unknown[],
) {
  try {
    await fn(client, ...args);
  } catch (err) {
    // 單一 handler 失敗不該讓整個 client 進 'error' 事件而 crash
    logger.error({ err }, `event ${eventName} handler ${file} threw`);
  }
}

function eventHandler(client: Client): void {
  const eventFolders = getAllFiles(join(__dirname, "..", "events"), true);

  for (const eventFolder of eventFolders) {
    const eventFiles = getAllFiles(eventFolder).sort(); // 確保按字母順序執行

    // 資料夾名稱就是 discord.js 的事件名；validations/ 是 interactionCreate 的
    // 前置檢查，掛在同一個事件上。
    const folderName = eventFolder.replace(/\\/g, "/").split("/").pop() as string;
    const eventName = (
      folderName === "validations" ? "interactionCreate" : folderName
    ) as keyof ClientEvents;

    const load = lazyLoader(eventFiles);

    // interactionCreate/ 底下的 handler 全部是元件互動（按鈕 / 選單 / Modal）的
    // 處理器，而且各自只認特定的 customId 前綴 —— 改用派發表只叫該叫的那幾支。
    // validations/ 不走派發表（它處理的是斜線指令與 autocomplete）。
    const useRouter = folderName === "interactionCreate";
    let router: InteractionRouter | null = null;
    const getRouter = () => {
      if (!router) {
        router = new InteractionRouter(
          load().map(({ file, fn }) => ({
            file,
            fn: fn as unknown as InteractionHandler,
          })),
        );
      }
      return router;
    };

    // discord.js 在新版會同時 emit 舊的 "ready" 跟 "clientReady"，所以這個
    // listener 若用 client.on 會被觸發兩次，造成 connectDb 同時跑兩條連線、
    // 而 suggestionScheduler 等後段 handler 可能在 connectDb 完成前先 race
    // 進 loadPanels（client.suggestionPanelsCollection 仍是 undefined → 噴
    // 警告）。ready 只要跑一次，所以改用 once。
    const register = eventName === "ready" ? "once" : "on";
    client[register](eventName, async (...args: unknown[]) => {
      // 維修模式：在派發任何 interactionCreate handler 前先攔截會寫入資料的互動，
      // 回維修公告並跳過本 folder 的所有 handler（按鈕 handler 各自獨立、迴圈不短路，
      // 只有在這個總派發點擋才防得住下游 DB 寫入）。
      if (eventName === "interactionCreate") {
        const interaction = args[0] as Interaction;
        if (maintenanceMode.isBlockedInteraction(interaction)) {
          await maintenanceMode.sendNotice(interaction);
          return;
        }
        // 舊玩法的按鈕在派發前就攔下，各 handler 不用各自判斷
        if (useRouter && hasCustomId(interaction) && isReplacedComponent(interaction.customId)) {
          // 有 customId 的互動（按鈕／選單／Modal）一定可以回覆
          const repliable = interaction as unknown as RepliableInteraction;
          await repliable
            .reply({
              components: [buildRedirect(repliable.user.id)],
              flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
            })
            .catch((e: Error) => logger.warn(`town redirect: ${e.message}`));
          return;
        }
      }

      if (useRouter) {
        const interaction = args[0] as Interaction;
        if (!hasCustomId(interaction)) return;
        for (const { file, fn } of getRouter().matchedRoutes(interaction.customId)) {
          const off = disabledModule(file, interaction.guildId);
          if (off) {
            // 沒有宣告前綴的 handler 每次互動都會被叫到，不代表這顆按鈕是它的
            if (fn.customIdPrefixes?.length) await replyModuleDisabled(interaction, off);
            continue;
          }
          await runHandler(eventName, file, fn as unknown as EventFunction, client, args);
        }
        return;
      }

      const guildId = eventGuildId(args);
      for (const { file, fn } of load()) {
        if (disabledModule(file, guildId)) continue;
        await runHandler(eventName, file, fn, client, args);
      }
    });
  }
}

export = eventHandler;
