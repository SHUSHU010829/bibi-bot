// 放著沒按的出勤，每 10 分鐘把到期的結算掉。
import type { Client } from "discord.js";
import { registerCron } from "../../utils/cronRegistry";
import { settleExpired } from "../../features/town/sortie/sortieService";

export = (client: Client) => {
  registerCron(client, {
    name: "sortie-expiry",
    label: "出勤到期結算",
    schedule: "*/10 * * * *",
    runner: async () => {
      await settleExpired(client);
    },
  });
};
