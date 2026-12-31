// 到期沒人接的委託，退酬金和手續費。
import type { Client } from "discord.js";
import { registerCron } from "../../utils/cronRegistry";
import { expireCommissions, recoverStuckCommissions } from "../../features/town/commission/commissionService";

export = (client: Client) => {
  registerCron(client, {
    name: "commission-expiry",
    label: "委託到期退款",
    schedule: "*/10 * * * *",
    runner: async () => {
      await recoverStuckCommissions(client);
      await expireCommissions(client);
    },
  });
};
