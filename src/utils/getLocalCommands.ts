import { join } from "path";
import type { BibiCommand } from "../types/command";
import getAllFiles = require("./getAllFiles");
import loadModule = require("./loadModule");

function getLocalCommands(exceptions: string[] = []): BibiCommand[] {
  const localCommands: BibiCommand[] = [];
  const commandCategories = getAllFiles(join(__dirname, "..", "commands"), true);

  for (const commandCategory of commandCategories) {
    const commandFiles = getAllFiles(commandCategory);

    for (const commandFile of commandFiles) {
      const commandObject = loadModule(commandFile);

      if (exceptions.includes(commandObject.name)) continue;
      localCommands.push(commandObject);
    }
  }

  return localCommands;
}

export = getLocalCommands;
