// 統一 logger：全專案日誌一律走這裡，不要再用 console.log。
//
//   logger.error(`[STOCK] 結算失敗：${errMessage(err)}`)   // 單純訊息
//   logger.warn({ source: "scratch-button", gameId }, "互動已逾期")  // 帶結構化欄位
//   logger.error({ err }, "派發獎勵失敗")                   // 帶 Error（會印 message + stack）
//
// 等級怎麼選：
//   error  例外、操作失敗、資料不一致 —— 需要有人去看的
//   warn   可容忍的失敗（重試會好、略過一筆、找不到頻道）
//   info   正常流程的里程碑（排程啟動、結算完成、管理員操作）
//   debug  逐筆細節、跳過原因、診斷用
//
// 輸出格式（dev 與 production 一致，只差有沒有顏色）：
//   2026-12-23 05:40:12 ERROR: [STOCK] 結算失敗：...
// 正式環境查詢：docker logs bbbot | grep -iE "error|warn|失敗"
//
// 環境變數：
//   LOG_LEVEL=error|warn|info|debug  （未設時一律 debug，不讓既有訊息消失）
type LogFn = (...args: any[]) => void;

interface BibiLogger {
  fatal: LogFn;
  error: LogFn;
  warn: LogFn;
  info: LogFn;
  debug: LogFn;
  trace: LogFn;
  child: (bindings: Record<string, unknown>) => BibiLogger;
}

type PinoFactory = typeof import("pino").pino;

let pino: PinoFactory | null;
try {
  pino = require("pino");
} catch (e) {
  pino = null;
}

function envLogLevel() {
  // 預設 debug：這個專案原本的 console.log 不分等級一律印出，
  // 預設 info 會讓既有的診斷訊息在正式環境直接消失。
  return process.env.LOG_LEVEL || "debug";
}

let logger: BibiLogger;

if (pino) {
  const opts = {
    level: envLogLevel(),
    base: { service: "discord_bot" },
    // 預設是數字（50 / 40），正式環境要 grep "error" 就抓不到
    formatters: { level: (label: string) => ({ level: label.toUpperCase() }) },
  };
  let stream: NodeJS.WritableStream | undefined;
  try {
    // 用同步 stream 而不是 transport：transport 會開 worker thread，
    // process.exit() 時尾端的日誌會掉。
    const pretty = require("pino-pretty");
    stream = pretty({
      colorize: process.env.NODE_ENV !== "production",
      translateTime: "SYS:yyyy-mm-dd HH:MM:ss",
      ignore: "pid,hostname,service,source",
      messageFormat: "{if source}[{source}] {end}{msg}",
      sync: true,
    });
  } catch (e) {
    stream = undefined;
  }
  logger = stream ? pino(opts, stream) : pino(opts);
} else {
  // pino 還沒裝 → 退化成最簡 console wrapper，介面相容
  const levels: Record<string, number> = {
    fatal: 60,
    error: 50,
    warn: 40,
    info: 30,
    debug: 20,
    trace: 10,
  };
  const threshold = levels[envLogLevel()] || 20;
  const log = (lvl: string, args: any[]) => {
    if (levels[lvl] < threshold) return;
    const [first, ...rest] = args;
    if (typeof first === "object" && first !== null) {
      const { source, ...meta } = first;
      const msg = rest[0] || "";
      console.log(`${lvl.toUpperCase()}: ${source ? `[${source}] ` : ""}${msg}`, meta);
    } else {
      console.log(`${lvl.toUpperCase()}: ${first}`, ...rest);
    }
  };
  const fallback: BibiLogger = {
    fatal: (...a) => log("fatal", a),
    error: (...a) => log("error", a),
    warn: (...a) => log("warn", a),
    info: (...a) => log("info", a),
    debug: (...a) => log("debug", a),
    trace: (...a) => log("trace", a),
    child: (bindings) => {
      const child = {} as BibiLogger;
      for (const lvl of Object.keys(levels)) {
        child[lvl as keyof BibiLogger] = ((...a: any[]) => {
          if (typeof a[0] === "object" && a[0] !== null) {
            log(lvl, [{ ...bindings, ...a[0] }, ...a.slice(1)]);
          } else {
            log(lvl, [{ ...bindings }, ...a]);
          }
        }) as never;
      }
      child.child = fallback.child;
      return child;
    },
  };
  logger = fallback;
}

export = logger;
