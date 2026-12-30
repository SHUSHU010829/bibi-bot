// /問答 — 有獎問答與預測
import { mergeCommands } from "../../utils/mergedCommand";
import quiz = require("./quiz");
import prediction = require("./prediction");

export = mergeCommands({
  name: "問答",
  description: "出一題有獎問答或預測 🎯",
  entries: [
    { name: "出題", command: quiz },
    { name: "預測", command: prediction },
  ],
});
