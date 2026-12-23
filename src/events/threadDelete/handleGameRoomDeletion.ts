import { isGameRoom, closeRoom } from "../../features/gameRoom/service";
import { errStack } from "../../utils/errorInfo";
import type { Client, ThreadChannel } from "discord.js";
import logger = require("../../utils/logger");

async function handleGameRoomDeletion(client: Client, thread: ThreadChannel) {
  try {
    if (!thread?.id || !isGameRoom(thread.id)) return;
    await closeRoom(client, thread.id, { reason: "thread_deleted" });
    logger.info(`[GAMEROOM] thread ${thread.id} 被刪 → 遊戲房標記關閉`);
  } catch (err) {
    logger.error(`handleGameRoomDeletion:\n${err}\n${errStack(err)}`);
  }
}

export = handleGameRoomDeletion;
