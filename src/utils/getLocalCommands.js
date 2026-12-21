// @ts-check
const { join } = require("path");
const getAllFiles = require("./getAllFiles");
const loadModule = require("./loadModule");

/**
 * @param {string[]} [exceptions]
 * @returns {import("../types/command").BibiCommand[]}
 */
module.exports = (exceptions = []) => {
  let localCommands = [];
  const commandCategories = getAllFiles(
    join(__dirname, "..", "commands"),
    true
  );

  for (const commandCategory of commandCategories) {
    const commandFiles = getAllFiles(commandCategory);

    for (const commandFile of commandFiles) {
      const commandObject = loadModule(commandFile);

      if (exceptions.includes(commandObject.name)) continue;
      localCommands.push(commandObject);
    }
  }

  return localCommands;
};
