// /dev — 開發者工具總入口
import { mergeCommands } from "../../utils/mergedCommand";
import dev = require("./dev");
import donation = require("./donation-admin");
import bossSpawn = require("../boss/spawnBoss");
import bossCancel = require("../boss/cancelBoss");
import bossHp = require("../boss/bossHp");
import bossStats = require("../boss/bossStats");
import lottery = require("../casino/lotteryAdmin");
import world = require("../worldEvent/worldEventAdmin");

export = mergeCommands({
  name: "dev",
  description: "[DEV ONLY] 開發者工具",
  devOnly: true,
  entries: [
    { inline: dev },
    {
      name: "boss",
      description: "BOSS 召喚、中止、血量與報表",
      leaves: [
        { name: "spawn", command: bossSpawn },
        { name: "clear", command: bossCancel },
        { name: "hp", command: bossHp },
        { name: "stats", command: bossStats },
      ],
    },
    { name: "lottery", command: lottery },
    { name: "donation", command: donation },
    { name: "world", command: world },
  ],
});
