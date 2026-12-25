// Slash command 模組的契約。111 個指令檔的 export 形狀完全一致（data + run，
// 另有可選的 ephemeral / autocomplete / devOnly），所以一個介面就能涵蓋。
//
// 尚未轉成 .ts 的指令檔可以先用 JSDoc 套上來，就能被 tsc 檢查：
//   /** @type {import("../../types/command").BibiCommand} */
//   module.exports = { data, run };

import type {
  AutocompleteInteraction,
  ButtonInteraction,
  ChatInputCommandInteraction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
  Client,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";

/**
 * `data` 有兩種形狀：多數指令是 SlashCommandBuilder，少數（/賭場 母指令、幾支用
 * 迴圈組 option 的賭場遊戲）直接就是序列化好的 JSON body。取 JSON 一律走
 * `utils/commandData`，不要直接呼叫 `data.toJSON()`。
 */
export type CommandData =
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder
  | RESTPostAPIChatInputApplicationCommandsJSONBody;

/**
 * 指令裡被按鈕 / select / modal 重用的進入點（「再挖一次」鈕、魔王看板攻擊鈕、
 * 批次數量 modal…）參數一律用這個別名：那些函式只用到 reply / editReply / user /
 * guildId 這類共通 API，寫死 ChatInputCommandInteraction 跟實際呼叫端對不起來。
 */
export type CommandEntryInteraction =
  | ChatInputCommandInteraction
  | ButtonInteraction
  | StringSelectMenuInteraction
  | ModalSubmitInteraction;

export interface BibiCommand {
  data: CommandData;
  run: (client: Client, interaction: ChatInputCommandInteraction) => Promise<unknown>;
  /** 查詢類指令設 true，提示呼叫端這支是 ephemeral（見 CLAUDE.md UX 檢查 #7） */
  ephemeral?: boolean;
  /** 管理員不受頻道分流限制，一般玩家照常 */
  adminAnyChannel?: boolean;
  /** 只有 developersId 名單可用 */
  devOnly?: boolean;
  /** 從 /help 與指令部署中排除 */
  deleted?: boolean;
  /** 只作為子指令容器，不單獨列在 /help */
  subcommandOnly?: boolean;
  /** 只在 serverId（測試伺服器）可用 */
  testMode?: boolean;
  /** 跳過 commandChannelGuard 的頻道判斷 */
  skipChannelGuard?: boolean;
  /** 覆寫頻道桶（預設依資料夾分流，見 utils/commandChannelGuard） */
  channelBuckets?: string[];
  userPermissions?: bigint[];
  botPermissions?: bigint[];
  autocomplete?: (client: Client, interaction: AutocompleteInteraction) => Promise<unknown>;
  /** 合併指令用：回傳這次實際呼叫的子指令，頻道分流與權限以它為準 */
  route?: (interaction: ChatInputCommandInteraction) => BibiCommand | undefined;
}
