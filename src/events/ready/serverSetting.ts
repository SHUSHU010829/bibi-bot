import "colors";

import { ActivityType } from "discord.js";
import { serverId } from "../../config";
import type { Client, ClientUser } from "discord.js";

function serverSetting(client: Client) {
  // ready 之後 client.user 必定存在
  const self = client.user as ClientUser;
  self.setActivity({
    name: "舒舒的台 🍿",
    type: ActivityType.Streaming,
    url: "https://www.twitch.tv/shushu010829",
  });

  console.log(`[INFO] ${self.username} is online!`.blue);
}

export = serverSetting;
