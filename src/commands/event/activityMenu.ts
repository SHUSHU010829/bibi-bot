// /活動 — 自辦活動與募資活動
import { mergeCommands } from "../../utils/mergedCommand";
import { feastOpenAt } from "../../features/feast/access";
import feast = require("./feast");
import hosted = require("./event");
import fundraise = require("./fundraise");

export = mergeCommands({
  name: "活動",
  description: "舉辦活動：自己出獎金，或大家募資 🎉",
  entries: [
    { name: "自辦", command: hosted },
    { name: "募資", command: fundraise },
    // 排定開張時間後才註冊，免得還沒公告就出現在指令清單
    ...(feastOpenAt() === null ? [] : [{ name: "請客", command: feast }]),
  ],
});
