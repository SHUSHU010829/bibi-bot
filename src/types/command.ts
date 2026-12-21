// Slash command 模組的契約。111 個指令檔的 export 形狀完全一致（data + run，
// 另有可選的 ephemeral / autocomplete / devOnly），所以一個介面就能涵蓋。
//
// 尚未轉成 .ts 的指令檔可以先用 JSDoc 套上來，就能被 tsc 檢查：
//   /** @type {import("../../types/command").BibiCommand} */
//   module.exports = { data, run };

import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from "discord.js";

export type CommandData =
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder;

export interface BibiCommand {
  data: CommandData;
  run: (client: Client, interaction: ChatInputCommandInteraction) => Promise<void>;
  /** 查詢類指令設 true，提示呼叫端這支是 ephemeral（見 CLAUDE.md UX 檢查 #7） */
  ephemeral?: boolean;
  /** 只有 developersId 名單可用 */
  devOnly?: boolean;
  /** 從 /help 與指令部署中排除 */
  deleted?: boolean;
  /** 只作為子指令容器，不單獨列在 /help */
  subcommandOnly?: boolean;
  /** 只在 serverId（測試伺服器）可用 */
  testMode?: boolean;
  userPermissions?: bigint[];
  botPermissions?: bigint[];
  autocomplete?: (client: Client, interaction: AutocompleteInteraction) => Promise<void>;
}
