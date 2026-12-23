import "colors";

import { isGameRoom, closeRoom } from "../../features/gameRoom/service";
import { errStack } from "../../utils/errorInfo";
import type { Client, ThreadChannel } from "discord.js";

async function handleGameRoomDeletion(client: Client, thread: ThreadChannel) {
  try {
    if (!thread?.id || !isGameRoom(thread.id)) return;
    await closeRoom(client, thread.id, { reason: "thread_deleted" });
    console.log(`[GAMEROOM] thread ${thread.id} 被刪 → 遊戲房標記關閉`.cyan);
  } catch (err) {
    console.log(`[ERROR] handleGameRoomDeletion:\n${err}\n${errStack(err)}`.red);
  }
}

export = handleGameRoomDeletion;
