// /稱號 — 稱號、展示徽章與贊助卡號
import { mergeCommands } from "../../utils/mergedCommand";
import title = require("./title");
import cardNumber = require("./cardNumber");

export = mergeCommands({
  name: "稱號",
  description: "等級卡稱號、展示徽章與贊助卡號 ✨",
  entries: [{ inline: title }, { name: "卡號", command: cardNumber }],
});
