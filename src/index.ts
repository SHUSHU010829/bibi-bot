import "dotenv/config";
import dns = require("node:dns");

dns.setDefaultResultOrder("ipv4first");

// @discordjs/rest 2.6.1 內部硬綁 undici 6.24.1，它的 fetch + FormData →
// Blob([Buffer]) → multipart encoder 在送圖片時會跟 Cloudflare 算錯 byte
// count，連線在 stream body 一半被 RST → UND_ERR_SOCKET。已用 /dev upload
// test 確認：同一張 PNG buffer，discord.js 路徑 15s timeout，raw undici
// 7.27 routes 553ms 200 OK。
//
// 解法：攔截 client.rest.options.makeRequest，遇到 multipart body 自己拆 FormData
// 用 undici 7.27 重新組多部分送出去，繞過 undici 6.24 的 bug。JSON 請求照舊
// 走 discord.js（沒壞的不動）。
import { setGlobalDispatcher, Agent, request as undiciRequest } from "undici";

setGlobalDispatcher(
  new Agent({
    connect: { timeout: 10_000 },
    headersTimeout: 20_000,
    bodyTimeout: 20_000,
  })
);

import { Client, GatewayIntentBits, Partials } from "discord.js";

import eventHandlers = require("./handlers/eventHandler");
import startHttpServer = require("./httpServer");
import "./utils/eventLoopMonitor";
import logger = require("./utils/logger");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildInvites,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction],
  rest: { timeout: 30_000 },
});

eventHandlers(client);
startHttpServer(client);

client.on("error", (err) => {
  logger.error({ err }, "[Client error]");
});

const CRLF = "\r\n";

/** FormData 的鴨子型別：只要能 entries() / getAll() 就當成 multipart body。 */
interface FormDataLike {
  entries(): IterableIterator<[string, unknown]>;
  getAll(name: string): unknown[];
}

/**
 * 送進 makeRequest 的 init。刻意不綁 undici 的 RequestInit：repo 根目錄與
 * @discordjs/rest 各自帶一份 undici 型別，兩邊的 FormData 互不相容
 * （就是這個 patch 要繞過的那個版本落差）。
 */
interface RequestInitLike {
  method?: string;
  headers?: unknown;
  body?: unknown;
}

/** FormData 的檔案部分（Blob / File）。 */
interface BlobLike {
  arrayBuffer(): Promise<ArrayBuffer>;
  name?: string;
  type?: string;
}

function isFormDataLike(body: unknown): body is FormDataLike {
  const b = body as Partial<FormDataLike> | null;
  return Boolean(
    b &&
      typeof b === "object" &&
      typeof b.entries === "function" &&
      typeof b.getAll === "function"
  );
}

function isBlobLike(value: unknown): value is BlobLike {
  const v = value as Partial<BlobLike> | null;
  return Boolean(v && typeof v === "object" && typeof v.arrayBuffer === "function");
}

async function sendMultipartViaUndici(
  url: string,
  init: RequestInitLike
): Promise<Response> {
  const boundary = `bibibot${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  const parts: Buffer[] = [];

  for (const [key, value] of (init.body as unknown as FormDataLike).entries()) {
    if (isBlobLike(value)) {
      const ab = await value.arrayBuffer();
      const filename = value.name || key;
      const type = value.type || "application/octet-stream";
      parts.push(
        Buffer.from(
          `--${boundary}${CRLF}` +
            `Content-Disposition: form-data; name="${key}"; filename="${filename}"${CRLF}` +
            `Content-Type: ${type}${CRLF}${CRLF}`
        )
      );
      parts.push(Buffer.from(ab));
      parts.push(Buffer.from(CRLF));
    } else {
      parts.push(
        Buffer.from(
          `--${boundary}${CRLF}` +
            `Content-Disposition: form-data; name="${key}"${CRLF}${CRLF}` +
            String(value) +
            CRLF
        )
      );
    }
  }
  parts.push(Buffer.from(`--${boundary}--${CRLF}`));
  const rawBody = Buffer.concat(parts);

  const headers: Record<string, string> = {};
  if (init.headers) {
    const src = init.headers as
      | Headers
      | Record<string, string>
      | [string, string][];
    const iter: Iterable<[string, string]> =
      typeof (src as Headers).entries === "function"
        ? (src as Headers).entries()
        : (Object.entries(src as Record<string, string>) as [string, string][]);
    for (const [k, v] of iter) {
      const lk = k.toLowerCase();
      if (lk === "content-type" || lk === "content-length") continue;
      headers[k] = v;
    }
  }
  headers["content-type"] = `multipart/form-data; boundary=${boundary}`;
  headers["content-length"] = String(rawBody.length);

  const res = await undiciRequest(url, {
    method: (init.method as "GET") || "GET",
    headers,
    body: rawBody,
  });
  const buf = await res.body.arrayBuffer();
  return new Response(buf, {
    status: res.statusCode,
    headers: res.headers as Record<string, string>,
  });
}

// options.makeRequest 在型別上是 readonly（這就是個 monkeypatch），所以寫入時
// 要繞過唯讀宣告；形狀仍然綁在 discord.js 自己的簽章上。
type MakeRequest = typeof client.rest.options.makeRequest;
const _origMakeRequest: MakeRequest = client.rest.options.makeRequest;
const patchedMakeRequest: MakeRequest = async function patchedMakeRequest(url, init) {
  if (isFormDataLike(init?.body)) {
    return sendMultipartViaUndici(url, init);
  }
  return _origMakeRequest(url, init);
};
(client.rest.options as { makeRequest: MakeRequest }).makeRequest = patchedMakeRequest;

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "[unhandledRejection]");
});
process.on("uncaughtException", (err) => {
  logger.error({ err }, "[uncaughtException]");
});

client.login(process.env.BOT_TOKEN);
