// /管理 — 玩家資產、等級與經濟
import { mergeCommands } from "../../utils/mergedCommand";
import giveCoins = require("../economy/giveCoins");
import giveItem = require("../economy/giveItem");
import dashboard = require("../economy/economyDashboard");
import stockEvent = require("../stock/stockEventAdmin");
import level = require("../level/levelAdmin");
import title = require("../title/titleAdmin");

export = mergeCommands({
  name: "管理",
  description: "[ADMIN] 玩家資產、等級、稱號與經濟",
  adminOnly: true,
  entries: [
    { name: "給金幣", command: giveCoins },
    { name: "給道具", command: giveItem },
    { name: "經濟", command: dashboard },
    { name: "股市事件", command: stockEvent },
    { name: "等級", command: level },
    { name: "稱號", command: title },
  ],
});
