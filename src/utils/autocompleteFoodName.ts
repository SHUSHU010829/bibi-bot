import type { AutocompleteInteraction, Client } from "discord.js";

import { respondChoices } from "./choiceInput";
import { foodNameChoices, FOOD_NAME_STRIP } from "../features/food/foodNameChoices";
import logger = require("./logger");

async function autocompleteFoodName(
  client: Client,
  interaction: AutocompleteInteraction,
) {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== "食物名稱") {
    return interaction.respond([]).catch(() => {});
  }

  try {
    const options = await foodNameChoices(client, interaction);
    await respondChoices(interaction, options, focused.value, { strip: FOOD_NAME_STRIP });
  } catch (err) {
    logger.error(`Food name autocomplete failed:\n${err}`);
    interaction.respond([]).catch(() => {});
  }
}

export = autocompleteFoodName;
