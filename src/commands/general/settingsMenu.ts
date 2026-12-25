// /設定 — 通知與個人偏好
import { mergeCommands } from "../../utils/mergedCommand";
import notify = require("./notifySettings");
import user = require("./userSettings");

export = mergeCommands({
  name: "設定",
  description: "私訊提醒與個人偏好 ⚙️",
  entries: [
    { name: "通知", command: notify },
    { name: "個人", command: user },
  ],
});
