// /信箱 — 退還暫存的物品與待收的轉帳 / 贈送
import { mergeCommands } from "../../utils/mergedCommand";
import mailbox = require("./mailbox");
import pending = require("./pendingTransfers");

export = mergeCommands({
  name: "信箱",
  description: "待領取的退還物品、待收的轉帳與贈送 📬",
  entries: [
    { name: "物品", command: mailbox },
    { name: "待收", command: pending },
  ],
});
