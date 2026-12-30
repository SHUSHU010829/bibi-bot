// 每分鐘收掉到時間的宴席並把公告改成散席，順便退掉付款到一半中斷的。
import type { Client } from "discord.js";
import { registerCron } from "../../utils/cronRegistry";
import { closeDue, recoverStuck } from "../../features/feast/feastService";
import { editTable } from "../../features/feast/feastMessage";

export = (client: Client) => {
  registerCron(client, {
    name: "feast-close",
    label: "宴席散席",
    schedule: "* * * * *",
    runner: async () => {
      await recoverStuck(client);
      for (const doc of await closeDue(client)) await editTable(client, doc);
    },
  });
};
