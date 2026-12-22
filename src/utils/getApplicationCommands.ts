import type { Client } from "discord.js";

async function getApplicationCommands(client: Client, guildId?: string | null) {
  if (guildId) {
    const guild = await client.guilds.fetch(guildId);
    const guildCommands = guild.commands;
    await guildCommands.fetch();
    return guildCommands;
  }

  const globalCommands = client.application!.commands;
  await globalCommands.fetch();
  return globalCommands;
}

export = getApplicationCommands;
