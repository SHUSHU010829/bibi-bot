// 風格註冊表：把每個風格 module 的 wallet/level markup builder 集中起來。
// 加新風格的三步驟：1) 新增 .js 檔；2) 在這裡 require 進來；3) 在 STYLES 加 key。

import type { CardStyleModule } from "./types";

import classic = require("./classic");
import temple = require("./temple");
import glitch = require("./glitch");
import vaporwave = require("./vaporwave");
import nordic = require("./nordic");
import leather = require("./leather");
import hologram = require("./hologram");
import graffiti = require("./graffiti");
import donor = require("./donor");

const STYLES: Record<string, CardStyleModule> = {
  classic,
  temple,
  glitch,
  vaporwave,
  nordic,
  leather,
  hologram,
  graffiti,
  donor,
};

const DEFAULT_STYLE = "classic";

function resolveStyleId(maybeStyleId: string | null | undefined) {
  if (!maybeStyleId) return DEFAULT_STYLE;
  const key = String(maybeStyleId).toLowerCase();
  return STYLES[key] ? key : DEFAULT_STYLE;
}

function getStyle(maybeStyleId: string | null | undefined) {
  const id = resolveStyleId(maybeStyleId);
  return { id, mod: STYLES[id] };
}

function listStyles() {
  return Object.keys(STYLES);
}

export { STYLES, DEFAULT_STYLE, getStyle, resolveStyleId, listStyles };