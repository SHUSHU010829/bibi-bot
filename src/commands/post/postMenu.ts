// /情勒文 — 拿一篇或新增一篇
import { mergeCommands } from "../../utils/mergedCommand";
import gaslight = require("./gaslight");
import increase = require("./increaseGaslight");

export = mergeCommands({
  name: "情勒文",
  description: "拿一篇現成的情勒文，或貢獻你的大作",
  entries: [
    { name: "生成", command: gaslight },
    { name: "新增", command: increase },
  ],
});
