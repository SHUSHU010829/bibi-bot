// /銀行 — 銀行各頁面與帳目紀錄
import { mergeCommands } from "../../utils/mergedCommand";
import bank = require("./bank");
import coinHistory = require("./coinHistory");
import taxHistory = require("./taxHistory");

export = mergeCommands({
  name: "銀行",
  description: "逼逼銀行：信用、定存、黃金、貸款、金流與稅務紀錄 🏦",
  entries: [
    { inline: bank },
    { name: "金流", command: coinHistory },
    { name: "稅務", command: taxHistory },
  ],
});
