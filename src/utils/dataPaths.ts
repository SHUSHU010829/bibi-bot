// Resolves data file paths with persistent-volume support.
// On Zeabur (or any platform), set DATA_DIR=/data (mounted volume) so runtime
// state survives redeploys. Without DATA_DIR, falls back to src/data/ for
// local development.
//
// First-time read: if the runtime file is missing but a default exists in
// src/data/, copy the default into DATA_DIR as a seed.

import fs = require("fs");
import path = require("path");
import logger = require("./logger");

export const DEFAULTS_DIR = path.join(__dirname, "..", "data");
export const RUNTIME_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : DEFAULTS_DIR;

let announced = false;
function announceOnce(): void {
  if (announced) return;
  announced = true;
  if (process.env.DATA_DIR) {
    logger.info(`[DATA] runtime data dir = ${RUNTIME_DIR}`);
  } else {
    logger.warn(
      `[DATA] DATA_DIR not set, using bundled ${RUNTIME_DIR} (not persistent on Zeabur)`
        );
  }
}

function ensureRuntimeDir(): void {
  if (!fs.existsSync(RUNTIME_DIR)) {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  }
}

// Returns the absolute path for a data file, seeding it from the bundled
// default on first access if needed.
export function getDataFile(filename: string): string {
  announceOnce();
  ensureRuntimeDir();

  const runtimePath = path.join(RUNTIME_DIR, filename);
  if (!fs.existsSync(runtimePath)) {
    const defaultPath = path.join(DEFAULTS_DIR, filename);
    if (
      RUNTIME_DIR !== DEFAULTS_DIR &&
      fs.existsSync(defaultPath)
    ) {
      try {
        fs.copyFileSync(defaultPath, runtimePath);
        logger.info(`[DATA] seeded ${filename} from defaults`);
      } catch (error) {
        logger.error(`failed to seed ${filename}: ${error}`);
      }
    }
  }
  return runtimePath;
}

