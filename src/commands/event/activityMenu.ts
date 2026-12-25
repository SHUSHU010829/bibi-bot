// /活動 — 自辦活動與募資活動
import { mergeCommands } from "../../utils/mergedCommand";
import hosted = require("./event");
import fundraise = require("./fundraise");

export = mergeCommands({
  name: "活動",
  description: "舉辦活動：自己出獎金，或大家募資 🎉",
  entries: [
    { name: "自辦", command: hosted },
    { name: "募資", command: fundraise },
  ],
});
