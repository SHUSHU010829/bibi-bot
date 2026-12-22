import "colors";

import { ActivityType } from "discord.js";
import { serverId } from "../../config";

function serverSetting(client) {
  client.user.setActivity({
    name: "舒舒的台 🍿",
    type: ActivityType.Streaming,
    url: "https://www.twitch.tv/shushu010829",
  });

  console.log(`[INFO] ${client.user.username} is online!`.blue);
}

export = serverSetting;
