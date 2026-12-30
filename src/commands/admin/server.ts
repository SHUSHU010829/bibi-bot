// /伺服器管理 — 活動、公告與社群功能
import { mergeCommands } from "../../utils/mergedCommand";
import eventAdmin = require("../event/eventAdmin");
import ticket = require("../ticket/ticket");
import roles = require("../roles/setup-roles");
import food = require("../food/foodAdmin");
import festival = require("../festival/festivalAdmin");
import recommendation = require("../recommendation/recommendationAdmin");

export = mergeCommands({
  name: "伺服器管理",
  description: "[ADMIN] 活動、票務、身分組與清單資料",
  adminOnly: true,
  entries: [
    { name: "活動", command: eventAdmin },
    { name: "票務", command: ticket },
    { name: "身分組", command: roles },
    { name: "食物", command: food },
    { name: "春節檔", command: festival },
    { name: "推薦", command: recommendation },
  ],
});
