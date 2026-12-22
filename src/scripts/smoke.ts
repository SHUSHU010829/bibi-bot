// 不連 Discord、不連 MongoDB 的啟動煙霧測試：npm run smoke
//
// 驗的是「這份程式碼還起得來」：原生模組可用、config 的 JSON 都解析得過、
// 所有指令與 event handler 都載得進來且 export 形狀正確、HTTP 路由掛得起來
// 且 DB 未就緒時回 503。tsc 看不到這些（它不執行 require），所以這是
// docker build 之後、部署之前最便宜的一道關卡。
//
// 原生模組（canvas / @resvg/resvg-js / gif-encoder-2）會在載入指令時就被
// require 進來（經由 src/utils/generate*Gif.js），所以沒裝好的環境會在第一關
// 就失敗，而不是等到玩家真的去抽獎才炸。

import path = require("path");
import type { Client } from "discord.js";

import getAllFiles = require("../utils/getAllFiles");
import loadModule = require("../utils/loadModule");
import toCommandJSON = require("../utils/commandData");

const results: { ok: boolean; name: string; detail: string }[] = [];

async function check(name: string, fn: () => unknown): Promise<void> {
  try {
    const detail = await fn();
    results.push({ ok: true, name, detail: typeof detail === "string" ? detail : "" });
  } catch (err) {
    results.push({ ok: false, name, detail: err instanceof Error ? err.message : String(err) });
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function main(): Promise<void> {
  await check("原生模組", () => {
    const names = ["canvas", "@resvg/resvg-js", "gif-encoder-2", "satori"];
    for (const name of names) require(name);
    return names.join("・");
  });

  // 驗的是「config 底下的 JSON 全部解析得過、index.js 的 spread 沒漏」，
  // 不驗值——serverId 之類的來自環境變數，沒有 .env 的環境本來就是 undefined。
  await check("config", () => {
    const config = require("../config");
    assert("serverId" in config, "config 沒有 serverId（index.js 的 spread 可能漏了）");
    assert(typeof config.commandMessages === "object", "config.commandMessages 不是物件");
    return `${Object.keys(config).length} 個 key`;
  });

  await check("指令模組", () => {
    const commands = require("../utils/getLocalCommands")();
    assert(commands.length > 0, "一個指令都沒載到");

    const names = new Set<string>();
    let registered = 0;

    for (const command of commands) {
      const label = command?.data?.name ?? "(無 data.name)";
      assert(typeof command.run === "function", `${label} 的 run 不是 function`);
      assert(command.data, `${label} 沒有 data`);

      const json = toCommandJSON(command.data);
      assert(typeof json.name === "string" && json.name.length > 0, `${label} 序列化後沒有 name`);

      if (command.subcommandOnly || command.deleted) continue;
      assert(!names.has(json.name), `指令名稱重複：${json.name}`);
      names.add(json.name);
      registered++;
    }

    return `${commands.length} 個檔案，${registered} 支會註冊`;
  });

  await check("事件 handler", () => {
    let count = 0;
    for (const dir of getAllFiles(path.join(__dirname, "..", "events"), true)) {
      for (const file of getAllFiles(dir)) {
        const handler = loadModule(file);
        assert(
          typeof handler === "function",
          `${path.relative(path.join(__dirname, ".."), file)} 的 export 不是 function` +
            "（用 export default 寫 TS 會變成 { __esModule, default }，要改 export =）"
        );
        count++;
      }
    }
    assert(count > 0, "一個 handler 都沒載到");
    return `${count} 支`;
  });

  await check("HTTP 伺服器 + DB 未就緒時的 503", async () => {
    const port = String(20000 + Math.floor(Math.random() * 10000));
    process.env.PORT = port;

    const startHttpServer = require("../httpServer");
    // 這一關只驗路由掛得起來與 503 行為，不需要真的 Client：
    // 全部路由摸到的只有 isReady() 與（被 requireDatabase 擋下的）client.database。
    const server = startHttpServer({ isReady: () => false } as unknown as Client);

    // listen() 是非同步綁定的，但這裡和 startHttpServer 同一個 tick，
    // 所以還沒 listening；已經 listening 的話直接往下走，不要等一個永遠不來的事件。
    if (!server.listening) {
      await new Promise((resolve) => server.once("listening", resolve));
    }
    const base = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${base}/health`);
      assert(health.status === 200, `/health 回 ${health.status}，預期 200`);

      const api = await fetch(`${base}/api/v1/u/1`);
      assert(api.status === 503, `/api/v1/u/1 回 ${api.status}，預期 503`);
      const body = (await api.json()) as { error?: string };
      assert(body.error === "starting", `503 的 body 是 ${JSON.stringify(body)}`);
    } finally {
      server.close();
    }

    return "/health 200・/api 503";
  });
}

main().then(() => {
  const failed = results.filter((r) => !r.ok);

  console.log("");
  for (const { ok, name, detail } of results) {
    console.log(`${ok ? "✅" : "❌"} ${name}${detail ? `：${detail}` : ""}`);
  }
  console.log("");

  if (failed.length) {
    console.log(`煙霧測試失敗：${failed.length} / ${results.length} 項`);
    process.exit(1);
  }
  console.log(`煙霧測試通過：${results.length} / ${results.length} 項`);
  process.exit(0);
});
