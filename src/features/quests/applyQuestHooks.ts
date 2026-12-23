import type { Client } from "discord.js";
import * as questService from "./questService";
import type { QuestHook, QuestHookCtx } from "./types";
import notifyQuestClaim = require("./notifyQuestClaim");
import logger = require("../../utils/logger");

// 在指令層套用一組任務進度，並對「自動入帳」的任務送出通知。
//
// ctx：
//   - interaction 供 notifyQuestClaim 以 ephemeral 私人回覆（無 interaction 則靜默不通知）
//   - guildId / member / username 供任務發幣
//
// 全程非阻塞、失敗靜默，不影響主指令流程。
async function applyQuestHooks(
  client: Client,
  ctx: QuestHookCtx | null | undefined,
  hooks: QuestHook[],
): Promise<void> {
  if (!Array.isArray(hooks) || hooks.length === 0) return;
  if (!client.questProgressCollection) return;

  const { userId, guildId, member, username } = ctx || {};
  if (!userId || !guildId) return;
  const claimCtx = { member, username };

  for (const hook of hooks) {
    try {
      let res: questService.ProgressUpdate | null = null;
      if (hook.type === "meta") {
        res = await questService
          .addMetaValue(
            client,
            userId,
            guildId,
            hook.questId,
            hook.key as string,
            hook.delta || 0,
            claimCtx,
          )
          .catch(() => null);
      } else {
        res = await questService
          .incrementProgress(
            client,
            userId,
            guildId,
            hook.questId,
            hook.delta ?? 1,
            claimCtx,
          )
          .catch(() => null);
      }
      if (res?.autoClaimed) {
        await notifyQuestClaim(client, ctx, res.autoClaimed);
      }
    } catch (e) {
      logger.error(`applyQuestHooks ${hook?.questId}: ${e}`);
    }
  }
}

export = applyQuestHooks;
