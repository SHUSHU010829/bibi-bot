import type { AutocompleteInteraction, Client } from "discord.js";
import logger = require("./logger");

async function autocompleteBeverageStore(
  client: Client,
  interaction: AutocompleteInteraction,
) {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== "飲料店") {
    return interaction.respond([]).catch(() => {});
  }

  const collection = client.collection;
  if (!collection) {
    return interaction.respond([]).catch(() => {});
  }

  try {
    const stores = await collection.distinct("beverageStore", {
      category: "beverage",
    });
    const query = (focused.value || "").toLowerCase();
    const filtered = stores
      .filter((s): s is string => typeof s === "string" && s.length > 0)
      .filter((s) => !query || s.toLowerCase().includes(query))
      .sort()
      .slice(0, 25)
      .map((s) => ({ name: s, value: s }));
    await interaction.respond(filtered);
  } catch (err) {
    logger.error(`Beverage store autocomplete failed:\n${err}`);
    interaction.respond([]).catch(() => {});
  }
}

export = autocompleteBeverageStore;
