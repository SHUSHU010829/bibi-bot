// /遊戲房 — 開房與關房
import { mergeCommands } from "../../utils/mergedCommand";
import open = require("./openGameRoom");
import close = require("./closeGameRoom");

export = mergeCommands({
  name: "遊戲房",
  description: "開一間遊戲房討論串，或把它關掉 🎮",
  entries: [
    { name: "開", command: open },
    { name: "關", command: close },
  ],
});
