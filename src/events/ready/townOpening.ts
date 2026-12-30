import type { Client } from "discord.js";
import { scheduleOpening } from "../../features/town/opening";

export = async (client: Client) => {
  // 測試啟動器不排開鎮補償，要試搬遷用 npm run town:migrate
  if (process.env.TEST_BOT === "true") return;
  await scheduleOpening(client);
};
