// /賭場 — 賭場遊戲母指令。各遊戲維持獨立檔案（標記 subcommandOnly），
// 這裡把它們的 builder 轉成 subcommand / subcommand group 掛在同一個指令下，
// 並依 subcommand 名稱 dispatch 回原本的 run()。

import {
  InteractionContextType,
  ApplicationCommandOptionType,
} from "discord.js";
import type {
  APIApplicationCommandOption,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import type { BibiCommand } from "../../types/command";
import toCommandJSON = require("../../utils/commandData");

import blackjack = require("./blackjack");
import crash = require("./crash");
import dragonGate = require("./dragonGate");
import hilo = require("./hilo");
import horseRacing = require("./horseRacing");
import keno = require("./keno");
import casinoHoldem = require("./casinoHoldem");
import pokerOpen = require("./pokerOpen");
import roulette = require("./roulette");
import sicbo = require("./sicbo");
import slot = require("./slot");
import tower = require("./tower");
import mines = require("./mines");
import plinko = require("./plinko");
import scratch = require("./scratch");
import baccarat = require("./baccarat");
import fishPrawnCrab = require("./fishPrawnCrab");
import luckyWheel = require("./luckyWheel");
import multiplierWheel = require("./multiplierWheel");
import russianRoulette = require("./russianRoulette");

const GAMES: BibiCommand[] = [
  blackjack,
  crash,
  dragonGate,
  hilo,
  horseRacing,
  keno,
  casinoHoldem,
  pokerOpen,
  roulette,
  sicbo,
  slot,
  tower,
  mines,
  plinko,
  scratch,
  baccarat,
  fishPrawnCrab,
  luckyWheel,
  multiplierWheel,
  russianRoulette,
];

const gameByName = new Map<string, BibiCommand>();

const options: APIApplicationCommandOption[] = GAMES.map((mod) => {
  const json = toCommandJSON(mod.data);
  gameByName.set(json.name, mod);

  const hasSubcommands = (json.options || []).some(
    (o) => o.type === ApplicationCommandOptionType.Subcommand,
  );
  return {
    type: hasSubcommands
      ? ApplicationCommandOptionType.SubcommandGroup
      : ApplicationCommandOptionType.Subcommand,
    name: json.name,
    description: json.description,
    options: json.options || [],
  } as APIApplicationCommandOption;
});

// options 是從各遊戲的 builder JSON 動態組出來的，所以 data 直接就是 JSON body，
// 不是 SlashCommandBuilder（呼叫端一律走 utils/commandData 取 JSON）。
const data: RESTPostAPIChatInputApplicationCommandsJSONBody = {
  name: "賭場",
  description: "賭場遊戲 🎰",
  contexts: [InteractionContextType.Guild],
  options,
};

const command: BibiCommand = {
  data,

  run: async (client, interaction) => {
    const name =
      interaction.options.getSubcommandGroup(false) ??
      interaction.options.getSubcommand();
    const game = gameByName.get(name);
    if (!game) return;
    await game.run(client, interaction);
  },
};

export = command;
