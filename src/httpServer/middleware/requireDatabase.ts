import type { Client } from "discord.js";
import type { RequestHandler } from "express";

import logger = require("../../utils/logger");

// startHttpServer(client) 在 client.login() 之前就執行，ready 事件裡的 connectDb
// 還沒把 collection 掛到 client 上。這段空窗期內打進來的 API 會摸到 undefined
// collection 而噴 TypeError 500；這裡統一擋成 503，讓呼叫端知道是「還沒好」而不是壞掉。
function requireDatabase(client: Client): RequestHandler {
  return (req, res, next) => {
    if (client.database) return next();
    logger.warn(
      { source: "http", path: req.originalUrl },
      "DB not ready, responding 503"
    );
    res.status(503).json({ error: "starting" });
  };
}

export = requireDatabase;
