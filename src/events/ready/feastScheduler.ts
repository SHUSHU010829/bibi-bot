// 每分鐘收掉到時間的宴席，把公告改成散席。
import type { Client } from "discord.js";
import { registerCron } from "../../utils/cronRegistry";
import { closeDue } from "../../features/feast/feastService";
import { editTable } from "../../features/feast/feastMessage";

export = (client: Client) => {
  registerCron(client, {
    name: "feast-close",
    label: "宴席散席",
    schedule: "* * * * *",
    runner: async () => {
      for (const doc of await closeDue(client)) await editTable(client, doc);
    },
  });
};
