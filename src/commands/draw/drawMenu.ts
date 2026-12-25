// /抽籤 — 籤詩、二選一、是非題
import { mergeCommands } from "../../utils/mergedCommand";
import straws = require("./straws");
import chooseOne = require("./chooseOne");
import ask = require("../ask/ask");

export = mergeCommands({
  name: "抽籤",
  description: "抽籤、幫你二選一、回答是非題 🧧",
  entries: [
    { name: "籤詩", command: straws },
    { name: "二選一", command: chooseOne },
    { name: "我想問", command: ask },
  ],
});
