import type { RESTPostAPIChatInputApplicationCommandsJSONBody } from "discord.js";
import type { CommandData } from "../types/command";

/**
 * 指令模組的 `data` 有兩種形狀：多數是 SlashCommandBuilder，少數（/賭場 母指令、
 * 幾支用迴圈組出 option 的賭場遊戲）直接就是序列化好的 JSON body。呼叫端一律
 * 用這支取 JSON，不要直接呼叫 `data.toJSON()`。
 */
function toCommandJSON(
  data: CommandData,
): RESTPostAPIChatInputApplicationCommandsJSONBody {
  return typeof (data as { toJSON?: unknown }).toJSON === "function"
    ? (data as { toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody }).toJSON()
    : (data as RESTPostAPIChatInputApplicationCommandsJSONBody);
}

export = toCommandJSON;
