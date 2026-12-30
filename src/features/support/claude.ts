// 客服呼叫 Claude 的唯一出口。只送問題內容與指令清單，不送玩家 ID 或名稱，內容也不寫進 log。
import axios from "axios";

import { support } from "../../config";
import { errMessage } from "../../utils/errorInfo";
import { supportApiKey } from "./apiKey";
import { takeAiCall, type AiPurpose } from "./limits";
import logger = require("../../utils/logger");

const ANTHROPIC_API = "https://api.anthropic.com/v1/messages";

interface ApiResponse {
  data?: {
    stop_reason?: string;
    content?: { type?: string; text?: string }[];
    usage?: { input_tokens?: number; output_tokens?: number };
  };
}

export type Post = (url: string, body: unknown, options: object) => Promise<ApiResponse>;

// 各伺服器用自己的金鑰，其中一把失效不能連累別人
const circuits = new Map<string, { failures: number; pausedUntil: number }>();

function recordFailure(guildId: string) {
  const circuit = circuits.get(guildId) ?? { failures: 0, pausedUntil: 0 };
  circuits.set(guildId, circuit);
  circuit.failures++;
  if (circuit.failures < support.ai.failuresBeforePause) return;
  circuit.failures = 0;
  circuit.pausedUntil = Date.now() + support.ai.pauseMinutes * 60_000;
  logger.warn(`[Support] 伺服器 ${guildId} 的 AI 連續失敗，暫停 ${support.ai.pauseMinutes} 分鐘`);
}

export const isAiAvailable = (guildId: string): boolean =>
  support.ai.enabled &&
  !!supportApiKey(guildId) &&
  Date.now() >= (circuits.get(guildId)?.pausedUntil ?? 0);

export interface AskOptions {
  guildId: string;
  purpose: AiPurpose;
  system: string;
  user: string;
  schema: object;
  /** 同一題的第二次請求，不再扣一次額度 */
  followUp?: boolean;
}

/** 回傳照 schema 的 JSON；沒有金鑰、超過今日上限或失敗時回 null。 */
export async function askClaude(
  { guildId, purpose, system, user, schema, followUp }: AskOptions,
  post: Post = axios.post,
): Promise<Record<string, unknown> | null> {
  if (!isAiAvailable(guildId)) return null;
  if (!followUp && !takeAiCall(guildId, purpose)) {
    logger.warn(`[Support] 伺服器 ${guildId} 今天的 AI 回答次數用完了`);
    return null;
  }
  try {
    const { data } = await post(
      ANTHROPIC_API,
      {
        model: support.ai.model,
        max_tokens: support.ai.maxTokens,
        output_config: { effort: support.ai.effort, format: { type: "json_schema", schema } },
        system,
        messages: [{ role: "user", content: user }],
      },
      {
        timeout: support.ai.timeoutMs,
        headers: {
          "x-api-key": supportApiKey(guildId),
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
      },
    );
    circuits.delete(guildId);
    logger.info(
      `[Support] AI stop=${data?.stop_reason} in=${data?.usage?.input_tokens} out=${data?.usage?.output_tokens}`,
    );
    if (data?.stop_reason !== "end_turn") return null;
    const text = data.content?.find((b) => b.type === "text")?.text;
    const parsed: unknown = text ? JSON.parse(text) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch (error) {
    const detail = (error as { response?: { data?: { error?: { message?: string } } } }).response?.data
      ?.error?.message;
    logger.warn(`[Support] AI 失敗：${detail || errMessage(error)}`);
    recordFailure(guildId);
    return null;
  }
}
