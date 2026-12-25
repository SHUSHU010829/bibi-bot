import getLocalCommands = require("../../utils/getLocalCommands");
import type { Client, Interaction } from "discord.js";
import { isCommandEnabled } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

async function autocompleteHandler(client: Client, interaction: Interaction) {
  if (!interaction.isAutocomplete()) return;

  const localCommands = getLocalCommands();
  const commandObject = localCommands.find(
    (cmd) => !cmd.subcommandOnly && cmd.data.name === interaction.commandName
  );

  if (!commandObject?.autocomplete) return;
  if (!isCommandEnabled(interaction.guildId, interaction.commandName)) return interaction.respond([]);

  try {
    await commandObject.autocomplete(client, interaction);
  } catch (err) {
    logger.error(
      `Autocomplete error in ${interaction.commandName}:\n${err}`);
  }
}

export = autocompleteHandler;
